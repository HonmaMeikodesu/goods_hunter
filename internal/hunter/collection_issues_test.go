package hunter

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func TestCollectionIssues(t *testing.T) {
	const owner = "a"
	const target = "https://auctions.yahoo.co.jp/search/search?p=private"
	s := &Service{scheduled: newScheduledCollectors(), discoverySignals: make(map[string]chan struct{})}
	job := jobKey{model.Yahoo, "search"}
	other := jobKey{model.Surveillance, "product"}
	changed := s.discoverySignal(owner)
	for _, err := range []error{market.PhoneOffline, market.FetchTimeout, market.RateLimited, market.CollectorAccessDenied} {
		s.recordIssue(owner, job, model.Yahoo, target, err)
	}
	select {
	case <-changed:
		t.Fatal("unexpected alert")
	default:
	}
	s.recordIssue(owner, job, model.Yahoo, target, market.CookiesExpired)
	select {
	case <-changed:
	default:
		t.Fatal("didn't wake a waiting device")
	}
	s.recordIssue(owner, other, model.Yahoo, target, market.Cloudflare)
	s.recordIssue(owner, job, model.Yahoo, target, market.FetchFailed)
	if s.CollectionIssues(owner)["yahoo"] != "login" || len(s.CollectionIssues("b")) != 0 {
		t.Fatal("lost login or mixed accounts")
	}
	s.recordIssue(owner, job, model.Yahoo, target, nil)
	if s.CollectionIssues(owner)["yahoo"] != "verification" {
		t.Fatal("unrelated task cleared the challenge")
	}
	s.recordIssue(owner, other, model.Yahoo, target, nil)
	s.scheduled.choices[owner] = config.CollectorPhone
	s.recordIssue(owner, job, model.Yahoo, target, market.LoginRequired)
	if len(s.CollectionIssues(owner)) != 0 {
		t.Fatal("stale reported issue")
	}
}

func TestRepairOnlyOpensSavedOwnerTask(t *testing.T) {
	const target = "https://www.suruga-ya.jp/search?search_word=test"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input map[string]string
		if r.URL.Path != "/repair" || json.NewDecoder(r.Body).Decode(&input) != nil || input["target_url"] != target {
			t.Error("unexpected repair request")
		}
		_, _ = w.Write([]byte(`{"success":true}`))
	}))
	defer server.Close()
	profile := market.NewProfile(strings.TrimPrefix(server.URL, "http://"))
	s := &Service{scheduled: newScheduledCollectors(), profiles: map[string]*market.Client{"a": profile}}
	s.recordIssue("a", jobKey{model.Surugaya, "search"}, model.Surugaya, target, market.Cloudflare)
	if s.dispatch("a") != profile || s.dispatch("b") == profile {
		t.Fatal("wrong profile")
	}
	if s.OpenRepair(t.Context(), "a", "yahoo") == nil || s.OpenRepair(t.Context(), "b", "surugaya") == nil {
		t.Fatal("wrong site or owner")
	}
	if err := s.OpenRepair(t.Context(), "a", "surugaya"); err != nil {
		t.Fatal(err)
	}
}
