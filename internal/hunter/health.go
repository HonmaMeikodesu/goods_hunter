package hunter

import (
	"context"
	"fmt"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/notify"
	"github.com/HonmaMeikodesu/goods_hunter/internal/store"
)

const yahooAlertKey = "goods-hunter:yahoo:login-alert:v1"

func (s *Service) checkYahoo(ctx context.Context) {
	reason := s.collector.YahooHeartbeat(ctx)
	s.logger.Info("Yahoo session check", "reason", reason)
	switch reason {
	case "NEEDS_LOGIN", "FC_NEEDS_LOGIN", "COOKIES_EXPIRED":
	default:
		return
	}
	if s.cfg.Email.ContactSystemOwner == "" {
		return
	}
	claimed, err := s.cache.SetNX(ctx, yahooAlertKey, "1", 24*time.Hour).Result()
	if err != nil {
		s.logger.Error("Yahoo session alert suppressed: cooldown store unavailable")
		return
	}
	if !claimed {
		return
	}
	err = s.sender.Send(ctx, notify.Message{
		To: s.cfg.Email.ContactSystemOwner, Subject: "Yahoo session needs login",
		Text: fmt.Sprintf("Yahoo session requires login or its cookies have expired (%s). "+
			"Check the session manager status and use the remote login command if needed. "+
			"Reminders are limited to once per 24 hours.", reason),
	})
	if err != nil {
		s.logger.Error("Yahoo session alert delivery failed; daily cooldown retained")
	}
}

func (s *Service) YesterdayScanCounts(ctx context.Context, now time.Time) (map[model.Site]store.SiteScanCounts, error) {
	local := now.In(s.cfg.Location)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, s.cfg.Location)
	return s.db.ScanCounts(ctx, today.AddDate(0, 0, -1), today)
}
