package hunter

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/robfig/cron/v3"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/notify"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
	"github.com/HonmaMeikodesu/goods_hunter/internal/store"
)

type taskCollector interface {
	Search(context.Context, model.Site, model.Condition) ([]model.Item, error)
	Snapshot(context.Context, model.Condition) (model.Snapshot, error)
}

type Collector interface {
	taskCollector
	YahooHeartbeat(context.Context) string
	Check(context.Context) error
}

type Service struct {
	ctx              context.Context
	db               *store.Store
	cache            *redis.Client
	collector        Collector
	profiles         map[string]*market.Client
	scheduled        scheduledCollectors
	sender           notify.Sender
	logger           *slog.Logger
	cfg              config.Config
	cron             *cron.Cron
	queue            chan struct{}
	mu               sync.Mutex
	jobs             map[jobKey]*job
	scanMu           sync.Mutex
	scans            map[string]map[model.Site]*siteScan
	scanSlots        chan struct{}
	discoveryMu      sync.Mutex
	discoverySignals map[string]chan struct{}
}

type jobKey struct {
	site model.Site
	id   string
}

type job struct {
	key        jobKey
	slot       chan struct{}
	mu         sync.Mutex // Protects setup and finalization from concurrent edits.
	entry      cron.EntryID
	generation uint64
	deleted    bool
}

func New(ctx context.Context, cfg config.Config, db *store.Store, cache *redis.Client, collector Collector, sender notify.Sender, logger *slog.Logger) *Service {
	profiles := make(map[string]*market.Client)
	for owner, address := range cfg.Mobile.ProfileCollectors {
		profiles[owner] = market.NewProfile(address)
	}
	return &Service{
		profiles: profiles,
		ctx:      ctx, cfg: cfg, db: db, cache: cache, collector: collector, sender: sender, logger: logger,
		scheduled: newScheduledCollectors(),
		cron:      cron.New(cron.WithLocation(cfg.Location)),
		jobs:      make(map[jobKey]*job), queue: make(chan struct{}, 1),
		scans: make(map[string]map[model.Site]*siteScan), scanSlots: make(chan struct{}, 3),
		discoverySignals: make(map[string]chan struct{}),
	}
}

func (s *Service) Restore(ctx context.Context) error {
	choices, err := s.db.ScheduledCollectors(ctx)
	if err != nil {
		return err
	}
	for owner, backend := range choices {
		s.scheduled.choices[owner] = config.CollectorBackend(backend)
	}
	watchers, err := s.db.Watchers(ctx, "")
	if err != nil {
		return err
	}
	for _, w := range watchers {
		j := &job{key: jobKey{w.Site, w.ID}, slot: make(chan struct{}, 1)}
		s.jobs[j.key] = j
		var trackPrice bool
		if w.Site == model.Surveillance {
			condition, _ := model.ReadCondition(w.Site, w.Condition)
			trackPrice = condition.TrackPrice
		}
		schedule, err := parseSchedule(w.Schedule, trackPrice)
		if err != nil {
			s.logger.Warn("Saved watcher has an invalid schedule", "site", w.Site, "id", w.ID)
			continue
		}
		s.schedule(j, schedule)
	}
	_, err = s.cron.AddFunc("0 * * * *", func() { s.checkYahoo(s.ctx) })
	return err
}

func (s *Service) Start()                { s.cron.Start() }
func (s *Service) Stop() context.Context { return s.cron.Stop() }

func (s *Service) List(ctx context.Context, owner string) ([]model.Watcher, error) {
	return s.db.Watchers(ctx, owner)
}

func (s *Service) Register(ctx context.Context, w model.Watcher) error {
	schedule, condition, err := prepare(&w)
	if err != nil {
		return err
	}
	w.ID = model.NewID()
	if w.Site == model.Surveillance && !condition.TrackPrice {
		if err := s.db.CheckDetailDuplicate(ctx, w); err != nil {
			return err
		}
		snapshot, err := s.dispatch(w.Owner).Snapshot(ctx, condition)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			snapshot = model.Snapshot{ID: condition.GoodID, Status: "invalid", Thumbnails: []string{}}
		}
		encoded, _ := json.Marshal(snapshot)
		raw := string(encoded)
		w.Snapshot = &raw
	}
	j := &job{key: jobKey{w.Site, w.ID}, slot: make(chan struct{}, 1)}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.db.CreateWatcher(ctx, w); err != nil {
		return err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	s.jobs[j.key] = j
	s.schedule(j, schedule)
	if condition.TrackPrice {
		go s.run(s.ctx, j, j.generation)
	}
	return nil
}

func (s *Service) Update(ctx context.Context, w model.Watcher) error {
	schedule, _, err := prepare(&w)
	if err != nil {
		return err
	}
	if w.ID == "" {
		return problem.InvalidRequest
	}
	j := s.findJob(jobKey{w.Site, w.ID})
	if j == nil {
		return problem.TaskNotFound
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	return s.updateWatcher(ctx, j, w, schedule)
}

// updateWatcher runs with the job locked.
func (s *Service) updateWatcher(ctx context.Context, j *job, w model.Watcher, schedule cron.Schedule) error {
	if j.deleted {
		return problem.TaskNotFound
	}
	if err := s.db.UpdateWatcher(ctx, w); err != nil {
		return err
	}
	s.schedule(j, schedule)
	return nil
}

func (s *Service) Delete(ctx context.Context, site model.Site, id, owner string) error {
	if id == "" || !site.Valid() {
		return problem.InvalidRequest
	}
	j := s.findJob(jobKey{site, id})
	if j == nil {
		return problem.TaskNotFound
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	return s.remove(ctx, j, owner)
}

func (s *Service) remove(ctx context.Context, j *job, owner string) error {
	if j.deleted {
		return problem.TaskNotFound
	}
	if err := s.db.DeleteWatcher(ctx, j.key.site, j.key.id, owner); err != nil {
		return err
	}
	s.forget(j)
	s.recordIssue(owner, j.key, "", "", nil)
	return nil
}

func (s *Service) forget(j *job) {
	s.cron.Remove(j.entry)
	j.deleted = true
	s.mu.Lock()
	delete(s.jobs, j.key)
	s.mu.Unlock()
}

func (s *Service) findJob(key jobKey) *job {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.jobs[key]
}

func (s *Service) schedule(j *job, schedule cron.Schedule) {
	if j.entry != 0 {
		s.cron.Remove(j.entry)
	}
	j.generation++
	generation := j.generation
	j.entry = s.cron.Schedule(schedule, cron.FuncJob(func() { s.run(s.ctx, j, generation) }))
}

func prepare(w *model.Watcher) (cron.Schedule, model.Condition, error) {
	if !w.Site.Valid() || w.Owner == "" || !validFreeze(w.FreezeStart, w.FreezeEnd) {
		return nil, model.Condition{}, problem.InvalidRequest
	}
	condition, err := model.ReadCondition(w.Site, w.Condition)
	if err != nil || (w.Site == model.Surveillance && len(condition.Schema) > 255) {
		return nil, model.Condition{}, problem.InvalidRequest
	}
	schedule, err := parseSchedule(w.Schedule, condition.TrackPrice)
	if err != nil {
		return nil, model.Condition{}, err
	}
	w.Condition = condition.Schema
	return schedule, condition, nil
}

func parseSchedule(spec string, trackPrice bool) (cron.Schedule, error) {
	if trackPrice && strings.HasPrefix(spec, priceIntervalPrefix) {
		if delay := priceTrackDelay(spec); delay > 0 {
			return cron.Every(delay), nil
		}
		return nil, problem.PriceTrackInterval
	}
	fields := strings.Fields(spec)
	if len(spec) > 255 || len(fields) != 5 || strings.ContainsAny(spec, "?@") {
		return nil, problem.InvalidRequest
	}
	schedule, err := cron.ParseStandard(strings.Join(fields, " "))
	if err != nil || schedule.Next(time.Now()).IsZero() {
		return nil, problem.InvalidRequest
	}
	return schedule, nil
}

func validFreeze(start, end *string) bool {
	if start == nil || end == nil {
		return start == nil && end == nil
	}
	_, startErr := time.Parse("15:04", *start)
	_, endErr := time.Parse("15:04", *end)
	return len(*start) == 5 && len(*end) == 5 && startErr == nil && endErr == nil
}

func frozen(w model.Watcher, now time.Time) bool {
	if w.FreezeStart == nil || w.FreezeEnd == nil || len(*w.FreezeStart) < 5 || len(*w.FreezeEnd) < 5 {
		return false
	}
	start, end := (*w.FreezeStart)[:5], (*w.FreezeEnd)[:5]
	clock := now.Format("15:04")
	if start > end {
		return clock >= start || clock < end
	}
	return clock >= start && clock < end
}

func (s *Service) run(ctx context.Context, j *job, generation uint64) {
	select {
	case j.slot <- struct{}{}:
		defer func() { <-j.slot }()
	default:
		return
	}
	_ = s.runWatcher(ctx, j, generation, false)
}

// The caller holds the watcher slot for the whole scan and its delivery.
func (s *Service) runWatcher(ctx context.Context, j *job, generation uint64, manual bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if j.key.site == model.Xianyu {
		select {
		case s.queue <- struct{}{}:
			defer func() { <-s.queue }()
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	j.mu.Lock()
	if j.deleted || generation != j.generation {
		j.mu.Unlock()
		return problem.TaskNotFound
	}
	w, err := s.db.Watcher(ctx, j.key.site, j.key.id)
	j.mu.Unlock()
	if err != nil {
		s.logWatcherError(j, err)
		return err
	}
	if !manual && frozen(w, time.Now().In(s.cfg.Location)) {
		return nil
	}
	var collector taskCollector = s.container(w.Owner)
	if !manual {
		collector = s.dispatch(w.Owner)
	}
	if w.Site == model.Surveillance {
		s.surveil(ctx, j, generation, w, collector)
		return nil
	}
	condition, err := model.ReadCondition(w.Site, w.Condition)
	var items []model.Item
	if err != nil {
		err = market.InvalidRequest
	} else {
		items, err = collector.Search(ctx, w.Site, condition)
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if _, phone := collector.(phoneCollector); !phone {
		j.mu.Lock()
		if !j.deleted && generation == j.generation {
			s.recordIssue(w.Owner, j.key, w.Site, market.SearchURL(w.Site, condition), err)
		}
		j.mu.Unlock()
	}
	outcome := market.FailureOf(err)
	if recordErr := s.db.RecordScan(ctx, w, string(outcome), time.Now()); recordErr != nil {
		s.logger.Error("Could not record search scan", "site", w.Site, "outcome", outcome, "error", recordErr)
	}
	if err != nil {
		s.logger.Warn("Search scan failed", "site", w.Site, "id", w.ID, "outcome", outcome)
		return err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.deleted || generation != j.generation {
		return problem.TaskNotFound
	}
	var saved int
	if _, phone := collector.(phoneCollector); phone {
		saved, err = s.db.AcceptScheduledPhoneResults(ctx, w, condition, items)
	} else {
		saved, err = s.db.AcceptSearch(ctx, w, condition, items, manual)
	}
	if err != nil {
		s.logWatcherError(j, err)
		return err
	}
	if saved > 0 {
		s.signalDiscoveries(w.Owner)
	}
	return nil
}

func (s *Service) surveil(ctx context.Context, j *job, generation uint64, w model.Watcher, collector taskCollector) {
	condition, err := model.ReadCondition(w.Site, w.Condition)
	if err != nil {
		s.logWatcherError(j, err)
		return
	}
	next, fetchErr := collector.Snapshot(ctx, condition)
	if _, phone := collector.(phoneCollector); !phone && ctx.Err() == nil {
		j.mu.Lock()
		if !j.deleted && generation == j.generation {
			s.recordIssue(w.Owner, j.key, market.DetailMarket(condition.DetailSite), market.DetailURL(condition.DetailSite, condition.GoodID), fetchErr)
		}
		j.mu.Unlock()
	}
	if fetchErr != nil && (!condition.TrackPrice || ctx.Err() != nil) {
		s.logWatcherError(j, fetchErr)
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.deleted || generation != j.generation {
		return
	}
	if condition.TrackPrice {
		err = s.deliverTrackedSnapshot(ctx, w, condition, next, fetchErr)
	} else {
		err = s.deliverSnapshot(ctx, j, w, condition, next)
	}
	if err != nil {
		s.logWatcherError(j, err)
	}
}

func (s *Service) deliverSnapshot(ctx context.Context, j *job, w model.Watcher, condition model.Condition, next model.Snapshot) error {
	var previous model.Snapshot
	if w.Snapshot != nil {
		_ = json.Unmarshal([]byte(*w.Snapshot), &previous)
	}
	sold := next.Status == "sold_out"
	if previous.Status == "" || previous.Status == "invalid" || previous.Price != next.Price || (sold && previous.Status != next.Status) {
		if err := s.saveListingUpdate(ctx, w, condition, previous, next); err != nil {
			return err
		}
		s.signalDiscoveries(w.Owner)
		if sold {
			s.forget(j)
		}
		return nil
	}
	if sold {
		return s.remove(ctx, j, w.Owner)
	}
	return nil
}

func (s *Service) saveListingUpdate(ctx context.Context, w model.Watcher, condition model.Condition, previous, next model.Snapshot) error {
	item := listingUpdate(condition, next)
	if previous.Price != "" && next.Price != "" && previous.Price != next.Price {
		item.Price = previous.Price + " → " + next.Price
	}
	return s.db.AcceptSnapshotUpdate(ctx, w, next, market.DetailMarket(condition.DetailSite), item, next.Status == "sold_out")
}

func listingUpdate(condition model.Condition, next model.Snapshot) model.Item {
	item := model.Item{
		ID: model.NewID(), Name: next.Name, URL: market.DetailURL(condition.DetailSite, next.ID),
		Price: next.Price, Status: next.Status, ListingUpdate: true,
	}
	if len(next.Thumbnails) > 0 {
		item.Image = next.Thumbnails[0]
	}
	return item
}

func (s *Service) logWatcherError(j *job, err error) {
	if errors.Is(err, context.Canceled) || errors.Is(err, problem.TaskNotFound) {
		return
	}
	s.logger.Error("Watcher failed", "site", j.key.site, "id", j.key.id, "error", err)
}
