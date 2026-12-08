package web

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/hunter"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
)

type mobilePriceTrack struct {
	ID              string     `json:"id"`
	Site            model.Site `json:"site"`
	URL             string     `json:"url"`
	Name            string     `json:"name"`
	Price           string     `json:"price"`
	Status          string     `json:"status"`
	AppAlerts       bool       `json:"appAlerts"`
	IntervalMinutes int        `json:"intervalMinutes,omitempty"`
	CheckedAt       *time.Time `json:"checkedAt,omitempty"`
	ReadError       string     `json:"readError,omitempty"`
}

func (s *server) mobilePriceTracks(r *http.Request, owner string) (any, error) {
	watchers, err := s.hunters.List(r.Context(), owner)
	if err != nil {
		return nil, err
	}
	rows := make([]mobilePriceTrack, 0)
	for _, w := range watchers {
		if w.Site != model.Surveillance {
			continue
		}
		condition, err := model.ReadCondition(w.Site, w.Condition)
		if err != nil {
			continue
		}
		var snapshot model.Snapshot
		if w.Snapshot != nil && json.Unmarshal([]byte(*w.Snapshot), &snapshot) != nil {
			snapshot = model.Snapshot{}
		}
		name := snapshot.Name
		if name == "" {
			name = condition.GoodID
		}
		var interval int
		if condition.TrackPrice {
			interval = hunter.PriceTrackMinutes(w.Schedule)
		}
		rows = append(rows, mobilePriceTrack{
			ID: w.ID, Site: market.DetailMarket(condition.DetailSite), URL: market.DetailURL(condition.DetailSite, condition.GoodID),
			Name: name, Price: snapshot.Price, Status: snapshot.Status,
			AppAlerts: condition.TrackPrice, IntervalMinutes: interval, CheckedAt: snapshot.CheckedAt, ReadError: snapshot.ReadError,
		})
	}
	return rows, nil
}

func (s *server) mobileAddPriceTrack(r *http.Request, owner string) (any, error) {
	var input struct {
		URL             string
		IntervalMinutes *int
	}
	if err := decodeJSON(r, &input); err != nil {
		return nil, err
	}
	return nil, s.hunters.TrackPrice(r.Context(), owner, input.URL, input.IntervalMinutes)
}

func (s *server) mobilePriceTrackInterval(r *http.Request, owner string) (any, error) {
	var input struct {
		ID              string
		IntervalMinutes int
	}
	if err := decodeJSON(r, &input); err != nil {
		return nil, err
	}
	return nil, s.hunters.SetPriceTrackInterval(r.Context(), owner, input.ID, input.IntervalMinutes)
}

func (s *server) mobileRemovePriceTrack(r *http.Request, owner string) (any, error) {
	var input struct{ ID string }
	if err := decodeJSON(r, &input); err != nil {
		return nil, problem.InvalidRequest
	}
	return nil, s.hunters.Delete(r.Context(), model.Surveillance, input.ID, owner)
}
