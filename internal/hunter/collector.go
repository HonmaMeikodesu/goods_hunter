package hunter

import (
	"context"
	"sync"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

// The selected backend is durable. Phone delivery requires a live poll.
type scheduledCollectors struct {
	mu            sync.Mutex
	saveMu        sync.Mutex
	choices       map[string]config.CollectorBackend
	phones        map[string]*phoneSession
	runs          map[string]*phoneRun
	fc, container *market.Client
}

type phoneSession struct {
	polling      int
	lastDelivery time.Time
	work         chan PhoneWork
	stop         chan struct{}
}

func (p *phoneSession) online() bool {
	return p != nil && (p.polling > 0 || time.Since(p.lastDelivery) < 3*time.Second)
}

type phoneRun struct {
	owner    string
	response chan PhoneResult
}

type PhoneResult struct {
	RunID   string `json:"runId"`
	Failure string `json:"failure"`
	market.PhoneSearchPage
	Detail *market.PhoneDetail `json:"detail,omitempty"`
}

type CollectorState struct {
	Backend     config.CollectorBackend `json:"backend"`
	PhoneOnline bool                    `json:"phoneOnline"`
}

type PhoneWork struct {
	Enabled            bool       `json:"enabled"`
	Site               model.Site `json:"site,omitempty"`
	RunID              string     `json:"runId,omitempty"`
	Detail             bool       `json:"detail,omitempty"`
	URL                string     `json:"url,omitempty"`
	RequiresYahooLogin bool       `json:"requiresYahooLogin"`
}

func newScheduledCollectors(cfg config.Config) scheduledCollectors {
	fc, container := cfg.FC, config.SelfHostedCollector()
	switch cfg.Collector.Backend {
	case config.CollectorSelfHosted:
		container = cfg.Collector
	case config.CollectorFC:
		fc = cfg.Collector
	}
	return scheduledCollectors{
		choices: make(map[string]config.CollectorBackend), phones: make(map[string]*phoneSession), runs: make(map[string]*phoneRun),
		fc: market.New(fc, cfg.Yahoo), container: market.New(container, cfg.Yahoo),
	}
}

// The server default remains in force until this account makes a choice.
func (s *Service) backendLocked(owner string) config.CollectorBackend {
	if backend := s.scheduled.choices[owner]; backend != "" {
		return backend
	}
	if s.cfg.Collector.Backend == config.CollectorSelfHosted {
		return config.CollectorSelfHosted
	}
	return config.CollectorFC
}

func (s *Service) ScheduledCollector(owner string) CollectorState {
	s.scheduled.mu.Lock()
	defer s.scheduled.mu.Unlock()
	q := s.scheduled.phones[owner]
	return CollectorState{Backend: s.backendLocked(owner), PhoneOnline: q.online()}
}

func (s *Service) SwitchCollector(ctx context.Context, owner string, backend config.CollectorBackend) error {
	switch backend {
	case config.CollectorFC:
		if !s.scheduled.fc.Configured() {
			return problem.FCUnavailable
		}
	case config.CollectorSelfHosted:
		check, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := s.scheduled.container.Check(check); err != nil {
			return problem.ContainerUnavailable
		}
	case config.CollectorPhone:
	default:
		return problem.InvalidRequest
	}
	// Serialize preference writes without blocking polls or running tasks on MySQL.
	s.scheduled.saveMu.Lock()
	defer s.scheduled.saveMu.Unlock()
	if err := s.db.SetScheduledCollector(ctx, owner, string(backend)); err != nil {
		return err
	}
	s.scheduled.mu.Lock()
	defer s.scheduled.mu.Unlock()
	s.scheduled.choices[owner] = backend
	if q := s.scheduled.phones[owner]; q != nil && backend != config.CollectorPhone {
		close(q.stop)
		delete(s.scheduled.phones, owner)
	}
	return nil
}

func (s *Service) dispatch(owner string) taskCollector {
	s.scheduled.mu.Lock()
	defer s.scheduled.mu.Unlock()
	backend := s.backendLocked(owner)
	if backend == config.CollectorPhone {
		return phoneCollector{s, owner}
	}
	if backend == s.cfg.Collector.Backend || s.scheduled.choices[owner] == "" {
		return s.collector
	}
	if backend == config.CollectorSelfHosted {
		return s.scheduled.container
	}
	return s.scheduled.fc
}

// The unbuffered channel only hands work to a connected phone. There is no
// backlog to replay after an outage.
func (s *Service) WaitForPhoneWork(ctx context.Context, owner string) (PhoneWork, error) {
	s.scheduled.mu.Lock()
	if s.backendLocked(owner) != config.CollectorPhone {
		s.scheduled.mu.Unlock()
		return PhoneWork{}, nil
	}
	p := s.scheduled.phones[owner]
	if p == nil {
		p = &phoneSession{work: make(chan PhoneWork), stop: make(chan struct{})}
		s.scheduled.phones[owner] = p
	}
	p.polling++
	s.scheduled.mu.Unlock()
	defer func() {
		s.scheduled.mu.Lock()
		p.polling--
		if ctx.Err() == nil {
			p.lastDelivery = time.Now()
		} else {
			p.lastDelivery = time.Time{}
		}
		s.scheduled.mu.Unlock()
	}()
	select {
	case <-ctx.Done():
		return PhoneWork{}, ctx.Err()
	case <-p.stop:
		return PhoneWork{}, nil
	case <-time.After(20 * time.Second):
		return PhoneWork{Enabled: true}, nil
	case work := <-p.work:
		return work, nil
	}
}

type phoneCollector struct {
	s     *Service
	owner string
}

func (p phoneCollector) Search(ctx context.Context, site model.Site, c model.Condition) ([]model.Item, error) {
	work := PhoneWork{Site: site, URL: market.SearchURL(site, c)}
	if site == model.Yahoo {
		work.RequiresYahooLogin, _ = market.YahooAdultCategory(c.Category)
	}
	result, err := p.s.fetchPhone(ctx, p.owner, work)
	if err != nil {
		return nil, err
	}
	return market.PhoneSearchItems(site, c, result.PhoneSearchPage)
}

func (p phoneCollector) Snapshot(ctx context.Context, c model.Condition) (model.Snapshot, error) {
	work := PhoneWork{Site: market.DetailMarket(c.DetailSite), URL: market.DetailURL(c.DetailSite, c.GoodID), Detail: true}
	result, err := p.s.fetchPhone(ctx, p.owner, work)
	if err != nil {
		return model.Snapshot{}, err
	}
	return market.PhoneSnapshot(c, result.PageURL, result.Detail)
}

func (s *Service) fetchPhone(ctx context.Context, owner string, work PhoneWork) (PhoneResult, error) {
	work.RunID, work.Enabled = model.NewID(), true
	if work.URL == "" {
		return PhoneResult{}, market.InvalidRequest
	}
	s.scheduled.mu.Lock()
	p := s.scheduled.phones[owner]
	if !p.online() {
		s.scheduled.mu.Unlock()
		return PhoneResult{}, market.PhoneOffline
	}
	run := &phoneRun{owner: owner, response: make(chan PhoneResult, 1)}
	s.scheduled.runs[work.RunID] = run
	s.scheduled.mu.Unlock()
	defer func() {
		s.scheduled.mu.Lock()
		delete(s.scheduled.runs, work.RunID)
		s.scheduled.mu.Unlock()
	}()
	// Allow a brief gap between successive polls when several tasks fire together.
	select {
	case <-ctx.Done():
		return PhoneResult{}, ctx.Err()
	case <-p.stop:
		return PhoneResult{}, market.PhoneOffline
	case <-time.After(3 * time.Second):
		return PhoneResult{}, market.PhoneOffline
	case p.work <- work:
	}
	select {
	case <-ctx.Done():
		return PhoneResult{}, ctx.Err()
	case <-p.stop:
		return PhoneResult{}, market.PhoneOffline
	case <-time.After(120 * time.Second):
		return PhoneResult{}, market.PhoneOffline
	case result := <-run.response:
		switch result.Failure {
		case "":
			return result, nil
		case "login", "auth-unconfirmed":
			return result, market.LoginRequired
		case "verification":
			return result, market.Cloudflare
		case "timeout":
			return result, market.FetchTimeout
		case "rate-limited":
			return result, market.RateLimited
		case "network-error", "proxy-error":
			return result, market.FetchFailed
		default:
			return result, market.UnverifiedResults
		}
	}
}

func (s *Service) PhoneResult(owner string, result PhoneResult) error {
	s.scheduled.mu.Lock()
	defer s.scheduled.mu.Unlock()
	run := s.scheduled.runs[result.RunID]
	if run == nil || run.owner != owner {
		return problem.TaskNotFound
	}
	delete(s.scheduled.runs, result.RunID)
	run.response <- result
	return nil
}
