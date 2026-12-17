package hunter

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

func startPhonePoll(t *testing.T, ctx context.Context, s *Service, owner string) <-chan PhoneWork {
	t.Helper()
	received := make(chan PhoneWork, 1)
	go func() { work, _ := s.WaitForPhoneWork(ctx, owner); received <- work }()
	for {
		s.scheduled.mu.Lock()
		q := s.scheduled.phones[owner]
		waiting := q != nil && q.polling > 0
		s.scheduled.mu.Unlock()
		if waiting {
			return received
		}
		if ctx.Err() != nil {
			t.Fatal("phone never connected")
		}
		time.Sleep(time.Millisecond)
	}
}

// Use the real polling path and bound both sides of the exchange.
func phoneExchange(t *testing.T, s *Service, owner string, tick func(), reply func(PhoneWork) PhoneResult) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	received := startPhonePoll(t, ctx, s, owner)
	done := make(chan struct{})
	go func() { defer close(done); tick() }()
	select {
	case <-ctx.Done():
		t.Fatal("cron did not deliver work")
	case work := <-received:
		if !work.Enabled || work.RunID == "" {
			t.Fatalf("no phone task: %+v", work)
		}
		result := reply(work)
		result.RunID = work.RunID
		if err := s.PhoneResult("someone-else", result); !errors.Is(err, problem.TaskNotFound) {
			t.Fatal("accepted another account")
		}
		if err := s.PhoneResult(owner, result); err != nil {
			t.Fatal(err)
		}
		if err := s.PhoneResult(owner, result); !errors.Is(err, problem.TaskNotFound) {
			t.Fatal("accepted a stale result")
		}
	}
	select {
	case <-ctx.Done():
		t.Fatal("cron never finished")
	case <-done:
	}
}

func TestPhoneDelivery(t *testing.T) {
	const owner = "owner"
	cfg := config.Config{}
	s := New(t.Context(), cfg, nil, nil, &fixtureCollector{}, nil, nil)
	s.scheduled.choices[owner] = config.CollectorPhone
	phone, ok := s.dispatch(owner).(phoneCollector)
	if !ok || s.dispatch("other") != s.collector {
		t.Fatal("backend not scoped to account")
	}
	w := model.Watcher{Owner: owner, Site: model.Yahoo}
	c := model.Condition{Keyword: "fixture", Category: "26146"}
	if _, err := phone.Search(t.Context(), w.Site, c); !errors.Is(err, market.PhoneOffline) {
		t.Fatalf("offline: %v", err)
	}
	phoneExchange(t, s, owner, func() {
		if _, err := phone.Search(t.Context(), w.Site, c); !errors.Is(err, market.LoginRequired) {
			t.Errorf("login: %v", err)
		}
	}, func(work PhoneWork) PhoneResult {
		if work.Detail || work.Site != w.Site || !work.RequiresYahooLogin || work.URL != market.SearchURL(w.Site, c) {
			t.Fatalf("bad work: %+v", work)
		}
		return PhoneResult{Failure: "login"}
	})
	if err := s.SwitchCollector(t.Context(), owner, "other"); !errors.Is(err, problem.InvalidRequest) {
		t.Fatal("unsupported backend")
	}
	s.scheduled.choices[owner] = "obsolete"
	if s.ScheduledCollector(owner).Backend != config.CollectorSelfHosted || s.dispatch(owner) != s.collector {
		t.Fatal("unknown saved backend must use the container")
	}
}

func testCollectorServer(t *testing.T, source string) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected health request")
		}
		_, _ = w.Write([]byte(`{"success":true,"source":"` + source + `"}`))
	}))
	t.Cleanup(srv.Close)
	return srv
}
