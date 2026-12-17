package web

import (
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/hunter"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
	"github.com/HonmaMeikodesu/goods_hunter/internal/store"
)

func (s *server) registerMobileRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/mobile/login", s.mobileHTTPS(s.mobileLogin))
	mux.HandleFunc("POST /api/mobile/logout", s.mobileHTTPS(s.withMobileLogin(s.mobileLogout)))
	mux.HandleFunc("GET /api/mobile/state", s.mobileHTTPS(s.withMobileLogin(s.mobileState)))
	mux.HandleFunc("GET /api/mobile/tasks", s.mobileHTTPS(s.withMobileLogin(s.mobileTasks)))
	mux.HandleFunc("POST /api/mobile/mode", s.mobileHTTPS(s.withMobileLogin(s.mobileMode)))
	mux.HandleFunc("POST /api/mobile/collector", s.mobileHTTPS(s.withMobileLogin(s.mobileCollector)))
	mux.HandleFunc("POST /api/mobile/phone-result", s.mobileHTTPS(s.withMobileLogin(s.mobilePhoneResult)))
	mux.HandleFunc("POST /api/mobile/phone-work", s.mobileHTTPS(s.withMobileLogin(s.mobilePhoneWork)))
	mux.HandleFunc("POST /api/mobile/scan", s.mobileHTTPS(s.withMobileLogin(s.mobileScan)))
	mux.HandleFunc("POST /api/mobile/phone-search", s.mobileHTTPS(s.withMobileLogin(s.mobilePhoneSearch)))
	mux.HandleFunc("GET /api/mobile/products", s.mobileHTTPS(s.withMobileLogin(s.mobileProducts)))
	mux.HandleFunc("GET /api/mobile/discoveries", s.mobileHTTPS(s.withMobileLogin(s.mobileDiscoveries)))
	mux.HandleFunc("POST /api/mobile/viewed", s.mobileHTTPS(s.withMobileLogin(s.mobileViewed)))
	mux.HandleFunc("GET /api/mobile/price-tracks", s.mobileHTTPS(s.withMobileLogin(s.mobilePriceTracks)))
	mux.HandleFunc("POST /api/mobile/price-tracks", s.mobileHTTPS(s.withMobileLogin(s.mobileAddPriceTrack)))
	mux.HandleFunc("POST /api/mobile/price-tracks/interval", s.mobileHTTPS(s.withMobileLogin(s.mobilePriceTrackInterval)))
	mux.HandleFunc("POST /api/mobile/price-tracks/remove", s.mobileHTTPS(s.withMobileLogin(s.mobileRemovePriceTrack)))
}

func (s *server) mobileHTTPS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		peer, _, _ := net.SplitHostPort(r.RemoteAddr)
		local := net.ParseIP(peer).IsLoopback()
		if r.TLS != nil || (local && s.mobile.Origin == "") ||
			(local && "https://"+r.Host == s.mobile.Origin && r.Header.Get("X-Forwarded-Proto") == "https") {
			next(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if s.mobile.Origin != "" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			http.Redirect(w, r, s.mobile.Origin+r.URL.EscapedPath(), http.StatusPermanentRedirect)
			return
		}
		writeJSON(w, http.StatusUpgradeRequired, response{Code: string(problem.ConnectionCode), Msg: "请使用 HTTPS"})
	}
}

func (s *server) validConnectionCode(code string) bool {
	provided, expected := sha256.Sum256([]byte(strings.TrimSpace(code))), sha256.Sum256([]byte(s.mobile.Code))
	return len(s.mobile.Code) >= 32 && subtle.ConstantTimeCompare(provided[:], expected[:]) == 1
}

func (s *server) mobileLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var input struct {
		credentials
		ConnectionCode string `json:"connectionCode"`
	}
	if err := decodeJSON(r, &input); err != nil {
		s.respond(w, r, nil, err)
		return
	}
	if !s.validConnectionCode(input.ConnectionCode) {
		writeJSON(w, http.StatusForbidden, response{Code: string(problem.ConnectionCode)})
		return
	}
	token, err := s.accounts.MobileLogin(r.Context(), input.Email, input.Password, s.mobile.Code)
	s.respond(w, r, map[string]string{"token": token}, err)
}

func mobileToken(r *http.Request) string {
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if strings.EqualFold(scheme, "Bearer") {
		return token
	}
	return ""
}

func (s *server) mobileLogout(r *http.Request, owner string) (any, error) {
	token := mobileToken(r)
	if err := s.accounts.LogoutMobile(r.Context(), s.mobile.Code, token); err != nil {
		return nil, err
	}
	s.browsers.revoke(owner, token, "")
	return nil, nil
}

func (s *server) withMobileLogin(handler authedHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		token := mobileToken(r)
		if token == "" {
			writeJSON(w, http.StatusUnauthorized, response{Code: string(problem.InvalidLogin)})
			return
		}
		owner, err := s.accounts.AuthenticateMobile(r.Context(), s.mobile.Code, token)
		switch {
		case errors.Is(err, problem.InvalidLogin), errors.Is(err, problem.ExpiredLogin):
			writeJSON(w, http.StatusUnauthorized, response{Code: err.Error()})
			return
		case err != nil:
			s.respond(w, r, nil, err)
			return
		}
		data, err := handler(r, owner)
		if r.Context().Err() == nil {
			s.respond(w, r, data, err)
		}
	}
}

type mobileState struct {
	hunter.ActiveState
	Collector        hunter.CollectorState `json:"collector"`
	Active           bool                  `json:"active"` // Older clients use this flag to enable manual searches.
	ProfileCollector bool                  `json:"profileCollector,omitempty"`
	RemoteBrowser    bool                  `json:"remoteBrowser,omitempty"`
}

func (s *server) mobileState(r *http.Request, owner string) (any, error) {
	return s.scanResponse(owner, s.hunters.ActiveState(owner)), nil
}

func (s *server) mobileDiscoveries(r *http.Request, owner string) (any, error) {
	var after *uint64
	if raw := r.URL.Query().Get("after"); raw != "" {
		cursor, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			return nil, problem.InvalidRequest
		}
		after = &cursor
	}
	update, err := s.hunters.WaitForDiscoveries(r.Context(), owner, after)
	if err != nil {
		return nil, err
	}
	return struct {
		store.DiscoveryUpdate
		CollectionIssues map[string]string `json:"collectionIssues"`
	}{update, s.hunters.CollectionIssues(owner)}, nil
}

type mobileSearchTask struct {
	ID                    string     `json:"id"`
	Keyword               string     `json:"keyword"`
	YesterdaySuccessRate  *float64   `json:"yesterdaySuccessRate"`
	LastPhoneSearchAt     *time.Time `json:"lastPhoneSearchAt,omitempty"`
	SearchURL             string     `json:"searchUrl,omitempty"`
	AdultMode             bool       `json:"adultMode,omitempty"`
	AdultOnly             bool       `json:"adultOnly,omitempty"`
	IncludesAdultCategory bool       `json:"includesAdultCategory,omitempty"`
	PhoneSearch           bool       `json:"phoneSearch,omitempty"`
}

type mobileSiteTasks struct {
	Site                 model.Site         `json:"site"`
	AdultModeSupported   bool               `json:"adultModeSupported"`
	YesterdaySuccessRate *float64           `json:"yesterdaySuccessRate"`
	LastPhoneSearchAt    *time.Time         `json:"lastPhoneSearchAt,omitempty"`
	Tasks                []mobileSearchTask `json:"tasks"`
}

func (s *server) mobileTasks(r *http.Request, owner string) (any, error) {
	watchers, err := s.hunters.List(r.Context(), owner)
	if err != nil {
		return nil, err
	}
	lastPhoneSearches, err := s.hunters.LastPhoneSearches(r.Context(), owner)
	if err != nil {
		return nil, err
	}
	counts, err := s.hunters.YesterdayScanCounts(r.Context(), time.Now())
	if err != nil {
		s.logger.Warn("Could not read yesterday's search scan counts", "error", err)
	}
	phoneSearchSites := r.URL.Query()["phoneSearch"]
	groups := make([]mobileSiteTasks, 0, len(model.Sites))
	indices := make(map[model.Site]int, len(model.Sites))
	for _, watcher := range watchers {
		if watcher.Site == model.Surveillance {
			continue
		}
		siteCounts := counts[watcher.Site]
		index, found := indices[watcher.Site]
		if !found {
			index = len(groups)
			indices[watcher.Site] = index
			groups = append(groups, mobileSiteTasks{
				Site: watcher.Site, AdultModeSupported: watcher.Site == model.Surugaya || watcher.Site == model.Yahoo,
				YesterdaySuccessRate: siteCounts.Overall.SuccessRate(),
			})
		}
		group := &groups[index]
		task := mobileSearchTask{ID: watcher.ID, YesterdaySuccessRate: siteCounts.Tasks[watcher.ID].SuccessRate()}
		if latest := lastPhoneSearches[watcher.Site][watcher.ID]; !latest.IsZero() {
			completedAt := latest.UTC()
			task.LastPhoneSearchAt = &completedAt
			if group.LastPhoneSearchAt == nil || completedAt.After(*group.LastPhoneSearchAt) {
				group.LastPhoneSearchAt = &completedAt
			}
		}
		if condition, err := model.ReadCondition(watcher.Site, watcher.Condition); err == nil {
			task.Keyword = condition.Keyword
			task.SearchURL = market.SearchURL(watcher.Site, condition)
			task.PhoneSearch = task.SearchURL != "" && market.SupportsPhoneSearch(watcher.Site) &&
				(watcher.Site == model.Surugaya || slices.Contains(phoneSearchSites, string(watcher.Site)))
			switch watcher.Site {
			case model.Surugaya:
				task.AdultMode = condition.AdultMode
				task.AdultOnly = task.AdultMode && condition.AdultOnly
			case model.Yahoo:
				task.IncludesAdultCategory, task.AdultOnly = market.YahooAdultCategory(condition.Category)
				task.AdultMode = task.AdultOnly
			}
		}
		group.Tasks = append(group.Tasks, task)
	}
	return groups, nil
}

func (s *server) mobileMode(r *http.Request, owner string) (any, error) {
	var input struct{ Active *bool }
	if err := decodeJSON(r, &input); err != nil || input.Active == nil {
		return nil, problem.InvalidRequest
	}
	// Accept legacy requests without persisting a notification preference.
	return s.mobileState(r, owner)
}

func (s *server) mobileScan(r *http.Request, owner string) (any, error) {
	var input struct{ Site model.Site }
	if err := decodeJSON(r, &input); err != nil {
		return nil, err
	}
	state, err := s.hunters.StartScan(r.Context(), owner, input.Site)
	return s.scanResponse(owner, state), err
}

func (s *server) scanResponse(owner string, state hunter.ActiveState) mobileState {
	return mobileState{ActiveState: state, Collector: s.hunters.ScheduledCollector(owner), Active: true, RemoteBrowser: s.browsers.has(owner), ProfileCollector: s.mobile.ProfileCollectors[owner] != ""}
}

func (s *server) mobileCollector(r *http.Request, owner string) (any, error) {
	var input struct{ Backend config.CollectorBackend }
	if err := decodeJSON(r, &input); err != nil {
		return nil, err
	}
	if err := s.hunters.SwitchCollector(r.Context(), owner, input.Backend); err != nil {
		return nil, err
	}
	return s.hunters.ScheduledCollector(owner), nil
}

func (s *server) mobilePhoneWork(r *http.Request, owner string) (any, error) {
	return s.hunters.WaitForPhoneWork(r.Context(), owner)
}

func (s *server) mobilePhoneResult(r *http.Request, owner string) (any, error) {
	r.Body = http.MaxBytesReader(nil, r.Body, 384*1024)
	var result hunter.PhoneResult
	if err := decodeJSON(r, &result); err != nil {
		return nil, err
	}
	return nil, s.hunters.PhoneResult(owner, result)
}

func (s *server) mobilePhoneSearch(r *http.Request, owner string) (any, error) {
	r.Body = http.MaxBytesReader(nil, r.Body, 384*1024)
	var input struct {
		TaskID string     `json:"taskId"`
		Site   model.Site `json:"site"`
		market.PhoneSearchPage
	}
	if err := decodeJSON(r, &input); err != nil {
		return nil, err
	}
	if input.Site == "" {
		input.Site = model.Surugaya
	}
	found, err := s.hunters.AcceptPhoneSearch(r.Context(), owner, input.Site, input.TaskID, input.PhoneSearchPage)
	return map[string]int{"found": found}, err
}

type mobileProduct struct {
	ID                 uint64                   `json:"id,string"`
	Site               model.Site               `json:"site"`
	Name               string                   `json:"name"`
	Price              string                   `json:"price"`
	URL                string                   `json:"url"`
	Image              string                   `json:"image"`
	Sold               bool                     `json:"sold"`
	FoundAt            time.Time                `json:"foundAt"`
	Trackable          bool                     `json:"trackable,omitempty"`
	PriceChange        bool                     `json:"priceChange,omitempty"`
	AvailabilityChange model.AvailabilityChange `json:"availabilityChange,omitempty"`
}

func (s *server) mobileProducts(r *http.Request, owner string) (any, error) {
	products, err := s.hunters.ActiveProducts(r.Context(), owner)
	if err != nil {
		return nil, err
	}
	rows := make([]mobileProduct, 0, len(products))
	for _, product := range products {
		item := product.Item
		_, linkErr := market.ParseDetailLink(item.URL)
		rows = append(rows, mobileProduct{ID: product.ID, Site: product.Site, Name: item.Name,
			Price: item.SearchPrice(product.Site), URL: item.URL, Image: item.Image, FoundAt: product.FoundAt,
			Trackable:   !item.PriceChange && item.AvailabilityChange == "" && linkErr == nil,
			PriceChange: item.PriceChange, AvailabilityChange: item.AvailabilityChange,
			Sold: item.Status == model.ListingSoldOut || (!item.ListingUpdate && product.Site == model.Mercari && item.Status != "STATUS_ON_SALE")})
	}
	return rows, nil
}

func (s *server) mobileViewed(r *http.Request, owner string) (any, error) {
	var input struct{ IDs []string }
	if err := decodeJSON(r, &input); err != nil || len(input.IDs) == 0 {
		return nil, problem.InvalidRequest
	}
	ids := make([]uint64, 0, len(input.IDs))
	for _, raw := range input.IDs {
		id, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || id == 0 {
			return nil, problem.InvalidRequest
		}
		ids = append(ids, id)
	}
	return nil, s.hunters.MarkActiveProductsViewed(r.Context(), owner, ids)
}
