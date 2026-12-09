package hunter

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

const priceIntervalPrefix = "@every "

func priceTrackDelay(spec string) time.Duration {
	value, hasPrefix := strings.CutPrefix(spec, priceIntervalPrefix)
	value, hasSuffix := strings.CutSuffix(value, "m")
	minutes, err := strconv.ParseUint(value, 10, 64)
	if !hasPrefix || !hasSuffix || err != nil || minutes == 0 || minutes > uint64((1<<63-1)/time.Minute) {
		return 0
	}
	return time.Duration(minutes) * time.Minute
}

// PriceTrackMinutes reports a regular interval, including existing cron-based defaults.
func PriceTrackMinutes(spec string) int {
	if delay := priceTrackDelay(spec); delay > 0 {
		return int(delay / time.Minute)
	}
	fields := strings.Fields(spec)
	if len(fields) != 5 || strings.Join(fields[1:], " ") != "* * * *" {
		return 0
	}
	if fields[0] == "*" {
		return 1
	}
	if step, ok := strings.CutPrefix(fields[0], "*/"); ok {
		if minutes, err := strconv.Atoi(step); err == nil && minutes > 0 && 60%minutes == 0 {
			return minutes
		}
	}
	if minute, err := strconv.Atoi(fields[0]); err == nil && minute >= 0 && minute < 60 {
		return 60
	}
	return 0
}

func priceTrackSchedule(minutes int) (string, error) {
	spec := priceIntervalPrefix + strconv.Itoa(minutes) + "m"
	if priceTrackDelay(spec) == 0 {
		return "", problem.PriceTrackInterval
	}
	return spec, nil
}

// TrackPrice adds a listing to App tracking or updates its existing App interval.
func (s *Service) TrackPrice(ctx context.Context, owner, link string, intervalMinutes *int) error {
	target, err := market.ParseDetailLink(link)
	if err != nil {
		return problem.PriceTrackingLink
	}
	schedule := "*/5 * * * *"
	if target.DetailSite == "yahoo" {
		schedule = "*/2 * * * *"
	}
	if intervalMinutes != nil {
		schedule, err = priceTrackSchedule(*intervalMinutes)
		if err != nil {
			return err
		}
	}
	w := model.Watcher{Site: model.Surveillance, Owner: owner, Schedule: schedule, Condition: target.DetailSchema(true)}
	if err := s.Register(ctx, w); !errors.Is(err, problem.DuplicateTask) {
		return err
	}

	id, err := s.db.DetailWatcherID(ctx, w)
	if err != nil {
		return err
	}
	j := s.findJob(jobKey{model.Surveillance, id})
	if j == nil {
		return problem.TaskNotFound
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.deleted {
		return problem.TaskNotFound
	}
	existing, err := s.db.Watcher(ctx, model.Surveillance, id)
	if err != nil {
		return err
	}
	before, err := model.ReadCondition(model.Surveillance, existing.Condition)
	if err != nil || existing.Owner != owner || before.DetailSite != target.DetailSite || before.GoodID != target.GoodID {
		return problem.TaskNotFound
	}
	if !before.TrackPrice {
		return problem.DuplicateTask
	}
	if intervalMinutes == nil {
		return nil
	}
	return s.changePriceTrackSchedule(ctx, j, existing, schedule)
}

func (s *Service) SetPriceTrackInterval(ctx context.Context, owner, id string, minutes int) error {
	spec, err := priceTrackSchedule(minutes)
	if err != nil {
		return err
	}
	return s.withPriceTrack(ctx, owner, id, func(j *job, w model.Watcher) error {
		return s.changePriceTrackSchedule(ctx, j, w, spec)
	})
}

func (s *Service) RemovePriceTrack(ctx context.Context, owner, id string) error {
	return s.withPriceTrack(ctx, owner, id, func(j *job, _ model.Watcher) error {
		return s.remove(ctx, j, owner)
	})
}

func (s *Service) withPriceTrack(ctx context.Context, owner, id string, change func(*job, model.Watcher) error) error {
	if id == "" {
		return problem.InvalidRequest
	}
	j := s.findJob(jobKey{model.Surveillance, id})
	if j == nil {
		return problem.TaskNotFound
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.deleted {
		return problem.TaskNotFound
	}
	w, err := s.db.Watcher(ctx, model.Surveillance, id)
	if err != nil {
		return err
	}
	if w.Owner != owner {
		return problem.TaskPermission
	}
	condition, err := model.ReadCondition(w.Site, w.Condition)
	if err != nil || !condition.TrackPrice {
		return problem.TaskNotFound
	}
	return change(j, w)
}

func (s *Service) changePriceTrackSchedule(ctx context.Context, j *job, w model.Watcher, spec string) error {
	if w.Schedule == spec {
		return nil
	}
	schedule, err := parseSchedule(spec, true)
	if err != nil {
		return err
	}
	w.Schedule = spec
	return s.updateWatcher(ctx, j, w, schedule)
}

func (s *Service) deliverTrackedSnapshot(ctx context.Context, w model.Watcher, condition model.Condition, next model.Snapshot, fetchErr error) error {
	var previous model.Snapshot
	if w.Snapshot != nil && json.Unmarshal([]byte(*w.Snapshot), &previous) != nil {
		previous = model.Snapshot{}
	}
	var priceChanged bool
	var availability model.AvailabilityChange
	observedPrice := next.Price
	if fetchErr != nil {
		next = previous
		next.ID = condition.GoodID
		failure := market.FailureOf(fetchErr)
		next.ReadError = market.Labels[failure]
		if failure == market.InvalidItems || failure == market.TargetMismatch {
			next.ReadError = "暂时无法读取商品信息"
		}
	} else {
		now := time.Now().UTC()
		next.CheckedAt = &now
		if next.Price == "" {
			next.Price = previous.Price
		}
		priceChanged = previous.Price != "" && observedPrice != "" && previous.Price != observedPrice
		switch {
		case previous.Status == model.ListingOnSale && next.Status == model.ListingSoldOut:
			availability = model.ListingBecameUnavailable
		case previous.Status == model.ListingSoldOut && next.Status == model.ListingOnSale:
			availability = model.ListingRestocked
		case next.Status != model.ListingOnSale && next.Status != model.ListingSoldOut:
			next.Status = previous.Status
		}
	}
	if !priceChanged && availability == "" {
		raw, _ := json.Marshal(next)
		return errors.Join(fetchErr, s.db.SaveSnapshot(ctx, w, string(raw)))
	}

	item := listingUpdate(condition, next)
	item.Price, item.PriceChange, item.AvailabilityChange = observedPrice, priceChanged, availability
	if priceChanged {
		item.Price = previous.Price + " → " + observedPrice
	}
	if err := s.db.AcceptSnapshotUpdate(ctx, w, next, market.DetailMarket(condition.DetailSite), item, false); err != nil {
		return err
	}
	s.signalDiscoveries(w.Owner)
	return nil
}
