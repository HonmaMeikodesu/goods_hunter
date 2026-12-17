package hunter

import (
	"context"
	"strings"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

type collectionIssue struct {
	site   model.Site
	reason string
	target string
}

// Keep the failing task, not just its site. A successful public listing says
// nothing about a different task that requires an authenticated session.
func (s *Service) recordIssue(owner string, key jobKey, site model.Site, target string, err error) {
	reason := ""
	switch market.FailureOf(err) {
	case market.LoginRequired, market.CookiesExpired:
		reason = "login"
	case market.Cloudflare, "CHALLENGE_REQUIRED":
		reason = "verification"
	case "VALID":
	default:
		return
	}
	s.scheduled.mu.Lock()
	defer s.scheduled.mu.Unlock()
	if s.backendLocked(owner) != config.CollectorSelfHosted {
		return
	}
	issues := s.scheduled.issues[owner]
	if reason == "" {
		if _, exists := issues[key]; !exists {
			return
		}
		delete(issues, key)
		if len(issues) == 0 {
			delete(s.scheduled.issues, owner)
		}
	} else {
		next := collectionIssue{site, reason, target}
		if issues[key] == next {
			return
		}
		if issues == nil {
			issues = make(map[jobKey]collectionIssue)
			s.scheduled.issues[owner] = issues
		}
		issues[key] = next
	}
	s.signalDiscoveries(owner)
}

// A complete snapshot lets a reconnecting device cancel resolved alerts even
// if the discovery cursor never changed. No task URLs are sent to the device.
func (s *Service) CollectionIssues(owner string) map[string]string {
	s.scheduled.mu.Lock()
	defer s.scheduled.mu.Unlock()
	result := map[string]string{}
	for _, issue := range s.scheduled.issues[owner] {
		site := strings.ToLower(string(issue.site))
		if result[site] != "login" {
			result[site] = issue.reason
		}
	}
	return result
}

func (s *Service) OpenRepair(ctx context.Context, owner, site string) error {
	profile := s.profiles[owner]
	if profile == nil {
		return problem.RemoteBrowserUnavailable
	}
	s.scheduled.mu.Lock()
	var selected collectionIssue
	for _, issue := range s.scheduled.issues[owner] {
		if strings.EqualFold(string(issue.site), site) {
			selected = issue
			if issue.reason == "login" {
				break
			}
		}
	}
	s.scheduled.mu.Unlock()
	if selected.target == "" {
		return problem.TaskNotFound
	}
	if selected.site == model.Yahoo && selected.reason == "login" {
		selected.target = "https://auctions.yahoo.co.jp/my"
	}
	return profile.OpenRepair(ctx, selected.target)
}
