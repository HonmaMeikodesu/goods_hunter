package web

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/HonmaMeikodesu/goods_hunter/internal/accounts"
	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/hunter"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/notify"
	"github.com/HonmaMeikodesu/goods_hunter/internal/store"
)

func TestProxyEndpointMatchesCollectorPayload(t *testing.T) {
	key := make([]byte, 32)
	path := filepath.Join(t.TempDir(), "config.yaml")
	contents := []byte("proxies: []\n# 模拟配置\n")
	if err := os.WriteFile(path, contents, 0600); err != nil {
		t.Fatal(err)
	}
	server, err := New(config.Config{ProxyKey: key, ProxyPath: path}, nil, nil, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/config/proxy", nil))
	var payload proxyPayload
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &payload) != nil {
		t.Fatalf("bad proxy response: %s", rec.Body)
	}
	raw, _ := json.Marshal(payload.Data)
	expected := sha256.Sum256(raw)
	if payload.Digest != hex.EncodeToString(expected[:]) {
		t.Fatal("proxy payload digest differs from the companion collector")
	}
	block, _ := aes.NewCipher(key)
	aead, _ := cipher.NewGCM(block)
	nonce, _ := hex.DecodeString(payload.Data.IV)
	message, _ := hex.DecodeString(payload.Data.Message)
	plain, err := aead.Open(nil, nonce, message, nil)
	if err != nil || string(plain) != string(contents) {
		t.Fatalf("companion decryption failed: %v", err)
	}
}

type mailCapture struct {
	messages []notify.Message
}

func (m *mailCapture) Send(_ context.Context, message notify.Message) error {
	m.messages = append(m.messages, message)
	return nil
}

func TestLegacyAccountAndWatcherRoutes(t *testing.T) {
	dsn, redisURL := os.Getenv("GOODS_HUNTER_TEST_MYSQL_DSN"), os.Getenv("GOODS_HUNTER_TEST_REDIS_URL")
	if dsn == "" || redisURL == "" {
		t.Skip("set the integration test MySQL DSN and Redis URL")
	}
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(dsn, loc)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	raw, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	redisOpts, err := redis.ParseURL(redisURL)
	if err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(redisOpts)
	defer cache.Close()
	const connectionCode = "local-fixture-mobile-code-with-enough-length"
	const origin = "https://watch.example.invalid"
	updatesDir := t.TempDir()
	releaseHash := strings.Repeat("a", 64)
	release, _ := json.Marshal(apkRelease{Version: "0.2.2", VersionCode: 4, RuntimeVersion: strings.Repeat("b", 40), SHA256: releaseHash, Bytes: 100})
	if err := os.WriteFile(filepath.Join(updatesDir, "latest.json"), release, 0600); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{Location: loc, PublicURL: origin, CookieKey: "fixture-cookie-key",
		Mobile: config.Mobile{Code: connectionCode, Origin: origin, UpdatesDir: updatesDir}}
	mail := &mailCapture{}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	auth := accounts.New(db, cache, mail, "operator@example.invalid", cfg.PublicURL)
	service := hunter.New(t.Context(), cfg, db, cache, market.New(cfg.Collector, cfg.Yahoo), mail, logger)
	if err := service.Restore(t.Context()); err != nil {
		t.Fatal(err)
	}
	handler, err := New(cfg, auth, service, logger)
	if err != nil {
		t.Fatal(err)
	}
	legacyEmail, newEmail := model.NewID()+"@example.invalid", model.NewID()+"@example.invalid"
	defer raw.Exec("DELETE FROM `user` WHERE email IN (?,?)", legacyEmail, newEmail)
	password := model.NewID() + "&+=空格"
	digest := sha256.Sum256([]byte(password))
	if err := db.CreateUser(t.Context(), legacyEmail, hex.EncodeToString(digest[:])); err != nil {
		t.Fatal(err)
	}
	oldToken := model.NewID()
	if err := db.SaveSession(t.Context(), legacyEmail, oldToken, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	mac := (&server{cookieKey: cfg.CookieKey}).signCookie(oldToken)
	oldCookies := []*http.Cookie{{Name: loginCookie, Value: oldToken}, {Name: loginCookie + ".sig", Value: mac}}

	call := func(method, path, kind, body string, cookies []*http.Cookie, status int, code string, token ...string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		r.Header.Set("Content-Type", kind)
		if len(token) > 0 {
			r.Header.Set("Authorization", "Bearer "+token[0])
		}
		for _, cookie := range cookies {
			r.AddCookie(cookie)
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, r)
		if out.Code != status {
			t.Fatalf("%s %s: got HTTP %d, want %d (%s)", method, path, out.Code, status, out.Body)
		}
		if code != "" {
			var envelope response
			if err := json.Unmarshal(out.Body.Bytes(), &envelope); err != nil || envelope.Code != code {
				t.Fatalf("%s %s: response code = %q, want %q", method, path, envelope.Code, code)
			}
		}
		return out
	}
	call("GET", "/", "", "", nil, 200, "")
	call("GET", "/goods/listGoodsWatcher", "", "", nil, 302, "")
	call("GET", "/goods/listGoodsWatcher", "", "", oldCookies[:1], 400, "010102")
	call("GET", "/goods/listGoodsWatcher", "", "", oldCookies, 200, "200")
	form := url.Values{"email": {legacyEmail}, "password": {password}}.Encode()
	login := call("POST", "/login", "application/x-www-form-urlencoded", form, nil, 200, "200")
	newCookies := login.Result().Cookies()
	if len(newCookies) != 2 || !newCookies[0].HttpOnly || !newCookies[0].Secure {
		t.Fatal("legacy signed Login Cookie was not issued")
	}
	call("POST", "/goods/registerGoodsWatcher", "application/json", `{"type":"Xianyu","schedule":"*/15 * * * *","searchCondition":{"keyword":"巡检","maxPrice":12.345}}`, newCookies, 400, "040001")
	call("POST", "/goods/registerGoodsWatcher", "application/json", `{"type":"Xianyu","schedule":"*/15 * * * *","searchCondition":{"keyword":"巡检","maxPrice":12.30}}`, newCookies, 200, "200")
	out := call("GET", "/goods/listGoodsWatcher", "", "", newCookies, 200, "200")
	var list struct{ Data []watcherRow }
	if err := json.Unmarshal(out.Body.Bytes(), &list); err != nil || len(list.Data) != 1 ||
		list.Data[0].Type != model.Xianyu || !strings.Contains(list.Data[0].Condition, "12.3") {
		t.Fatalf("unexpected watcher list: %s", out.Body)
	}
	watcher := list.Data[0]

	newPassword := model.NewID()
	reg, _ := json.Marshal(credentials{Email: newEmail, Password: newPassword})
	call("POST", "/register", "application/json", string(reg), nil, 200, "200")
	matches := regexp.MustCompile(`code=([a-f0-9-]+)`).FindStringSubmatch(mail.messages[0].HTML)
	if len(matches) != 2 {
		t.Fatal("registration mail is missing a confirmation link")
	}
	call("GET", "/register/confirm?code="+matches[1], "", "", nil, 200, "200")
	call("GET", "/register/confirm?code="+matches[1], "", "", nil, 400, "030402")
	otherUser := call("POST", "/login/", "application/json", string(reg), nil, 200, "200").Result().Cookies()
	remove := "/goods/unregisterGoodsWatcher?type=Xianyu&id=" + watcher.ID
	update, _ := json.Marshal(watcherBody{ID: watcher.ID, Site: model.Xianyu, Schedule: "*/20 * * * *",
		SearchCondition: json.RawMessage(`{"keyword":"巡检","maxPrice":12.3}`)})
	call("POST", "/goods/updateGoodsWatcher", "application/json", string(update), otherUser, 400, "030503")
	call("GET", remove, "", "", otherUser, 400, "030503")
	call("POST", "/goods/updateGoodsWatcher", "application/json", string(update), newCookies, 200, "200")
	call("GET", remove, "", "", newCookies, 200, "200")
	call("GET", remove, "", "", newCookies, 400, "030502")

	const mobile = "/api/mobile/"
	call("GET", mobile+"state", "", "", oldCookies, 401, "010102")
	call("GET", mobile+"state", "", "", nil, 401, "010102", oldToken)
	call("GET", mobile+"tasks", "", "", oldCookies, 401, "010102")
	for _, route := range []string{"collector", "phone-work", "phone-result"} {
		call("POST", mobile+route, "application/json", `{}`, oldCookies, 401, "010102")
	}
	call("POST", mobile+"phone-search", "application/json", `{}`, oldCookies, 401, "010102")
	call("GET", mobile+"discoveries", "", "", oldCookies, 401, "010102")
	passwordOnly, _ := json.Marshal(credentials{Email: legacyEmail, Password: password})
	call("POST", mobile+"login", "application/json", string(passwordOnly), nil, 403, "040003")
	loginBody, _ := json.Marshal(map[string]string{"email": legacyEmail, "password": password, "connectionCode": connectionCode})
	loggedIn := call("POST", mobile+"login", "application/json", string(loginBody), nil, 200, "200")
	var session struct{ Data struct{ Token string } }
	if err := json.Unmarshal(loggedIn.Body.Bytes(), &session); err != nil || session.Data.Token == "" {
		t.Fatal("mobile login did not return a session token")
	}
	token := session.Data.Token
	call("POST", mobile+"collector", "application/json", `{"backend":"invalid"}`, nil, 400, "040001", token)
	call("POST", mobile+"collector", "application/json", `{"backend":"fc"}`, nil, 400, "040008", token)
	call("POST", mobile+"phone-result", "application/json", `{"runId":"stale"}`, nil, 400, "030502", token)
	if out := call("POST", mobile+"phone-work", "application/json", `{}`, nil, 200, "200", token); !strings.Contains(out.Body.String(), `"enabled":false`) {
		t.Fatal("phone work available before switching")
	}

	defer auth.LogoutMobile(t.Context(), connectionCode, token)
	keyDigest := sha256.Sum256([]byte(connectionCode + "\x00" + token))
	sessionKey := "goods-hunter:mobile-session:" + hex.EncodeToString(keyDigest[:])
	call("GET", mobile+"discoveries?after=invalid", "", "", nil, 400, "040001", token)
	initialDiscoveries := call("GET", mobile+"discoveries", "", "", nil, 200, "200", token)
	if initialDiscoveries.Header().Get("Cache-Control") != "no-store" || !strings.Contains(initialDiscoveries.Body.String(), `"cursor":"0","alerts":0`) {
		t.Fatalf("unexpected first discovery cursor: %s", initialDiscoveries.Body)
	}
	call("GET", mobile+"price-tracks", "", "", nil, 401, "010102")
	if err := db.CreateWatcher(t.Context(), model.Watcher{ID: model.NewID(), Site: model.Surveillance, Owner: legacyEmail,
		Schedule: "0 * * * *", Condition: `{"type":"mercari","goodId":"m456"}`}); err != nil {
		t.Fatal(err)
	}
	call("POST", mobile+"price-tracks", "application/json", `{"url":"https://example.invalid/item/m123"}`, nil, 400, "040005", token)
	call("POST", mobile+"price-tracks", "application/json", `{"url":"https://jp.mercari.com/item/m123","intervalMinutes":3}`, nil, 200, "200", token)
	call("POST", mobile+"price-tracks", "application/json", `{"url":"https://jp.mercari.com/item/m123?ref=app"}`, nil, 200, "200", token)
	trackList := call("GET", mobile+"price-tracks", "", "", nil, 200, "200", token)
	var tracks struct{ Data []mobilePriceTrack }
	if json.Unmarshal(trackList.Body.Bytes(), &tracks) != nil || len(tracks.Data) != 1 ||
		tracks.Data[0].Site != model.Mercari || !tracks.Data[0].AppAlerts || tracks.Data[0].IntervalMinutes != 3 {
		t.Fatalf("unexpected App price tracking list: %s", trackList.Body)
	}
	editBody, _ := json.Marshal(map[string]any{"id": tracks.Data[0].ID, "intervalMinutes": 7})
	call("POST", mobile+"price-tracks/interval", "application/json", `{"intervalMinutes":0}`, nil, 400, "040006", token)
	call("POST", mobile+"price-tracks/interval", "application/json", string(editBody), nil, 200, "200", token)
	edited := call("GET", mobile+"price-tracks", "", "", nil, 200, "200", token)
	if !strings.Contains(edited.Body.String(), `"intervalMinutes":7`) {
		t.Fatalf("price tracking list did not show the edited interval: %s", edited.Body)
	}
	removeBody, _ := json.Marshal(map[string]string{"id": tracks.Data[0].ID})
	call("POST", mobile+"price-tracks/remove", "application/json", string(removeBody), nil, 200, "200", token)
	assertPersistent := func() {
		t.Helper()
		if ttl, err := cache.TTL(t.Context(), sessionKey).Result(); err != nil || ttl != -1 {
			t.Fatalf("App session TTL = %v, want persistent: %v", ttl, err)
		}
	}
	assertPersistent()
	// An already-issued App session carries a TTL on the same Redis key.
	if changed, err := cache.Expire(t.Context(), sessionKey, time.Hour).Result(); err != nil || !changed {
		t.Fatalf("could not set the legacy App session TTL: %v", err)
	}
	call("POST", mobile+"scan", "application/json", `{}`, nil, 200, "200", token)
	assertPersistent()
	rotated := cfg
	rotated.Mobile.Code = connectionCode + "-rotated"
	rotatedHandler, err := New(rotated, auth, service, logger)
	if err != nil {
		t.Fatal(err)
	}
	oldSessionRequest := httptest.NewRequest(http.MethodGet, origin+mobile+"state", nil)
	oldSessionRequest.Header.Set("Authorization", "Bearer "+token)
	oldSessionResponse := httptest.NewRecorder()
	rotatedHandler.ServeHTTP(oldSessionResponse, oldSessionRequest)
	if oldSessionResponse.Code != http.StatusUnauthorized {
		t.Fatalf("rotated code accepted the old App session: HTTP %d", oldSessionResponse.Code)
	}
	call("POST", mobile+"mode", "application/json", `{"active":true}`, nil, 200, "200", token)
	call("POST", mobile+"scan", "application/json", `{"site":"Surveillance"}`, nil, 400, "040001", token)
	call("POST", mobile+"scan", "application/json", `{}`, nil, 200, "200", token)
	state := call("GET", mobile+"state", "", "", nil, 200, "200", token)
	if state.Header().Get("Cache-Control") != "no-store" || !strings.Contains(state.Body.String(), `"active":true`) {
		t.Fatal("legacy search capability missing or response allows caching")
	}
	for _, task := range []model.Watcher{
		{Site: model.Surugaya, Owner: legacyEmail, Condition: `{"keyword":"限定 版","adultMode":true,"adultOnly":true}`},
		{Site: model.Surugaya, Owner: legacyEmail, Condition: `{"keyword":"通常版"}`},
		{Site: model.Yahoo, Owner: legacyEmail, Condition: `{"keyword":"父分类","category":26084}`},
		{Site: model.Yahoo, Owner: legacyEmail, Condition: `{"keyword":"成人分支","category":"26146"}`},
		{Site: model.Yahoo, Owner: legacyEmail, Condition: `{"keyword":"成人子分类","category":2084297892}`},
		{Site: model.Yahoo, Owner: legacyEmail, Condition: `{"keyword":"普通分类","category":2084023789}`},
		{Site: model.Xianyu, Owner: newEmail, Condition: `{"keyword":"other user's keyword"}`},
		{Site: model.Surveillance, Owner: legacyEmail, Condition: `{"type":"mercari","goodId":"m123"}`},
	} {
		task.ID, task.Schedule = model.NewID(), "0 0 31 12 *"
		save := db.CreateWatcher
		if task.Site == model.Surugaya || task.Site == model.Yahoo {
			save = service.Register
		}
		if err := save(t.Context(), task); err != nil {
			t.Fatal(err)
		}
	}
	tasks := call("GET", mobile+"tasks", "", "", nil, 200, "200", token)
	var groups struct{ Data []mobileSiteTasks }
	if err := json.Unmarshal(tasks.Body.Bytes(), &groups); err != nil || tasks.Header().Get("Cache-Control") != "no-store" ||
		len(groups.Data) != 2 || groups.Data[0].Site != model.Yahoo || !groups.Data[0].AdultModeSupported || len(groups.Data[0].Tasks) != 4 ||
		groups.Data[1].Site != model.Surugaya || !groups.Data[1].AdultModeSupported || len(groups.Data[1].Tasks) != 2 {
		t.Fatalf("unexpected mobile tasks: %s", tasks.Body)
	}
	ownTask := model.Watcher{Site: model.Yahoo, ID: groups.Data[0].Tasks[0].ID}
	otherTask := model.Watcher{Site: model.Yahoo, ID: model.NewID(), Owner: newEmail,
		Schedule: "0 0 31 12 *", Condition: `{"keyword":"another Yahoo task"}`}
	if err := db.CreateWatcher(t.Context(), otherTask); err != nil {
		t.Fatal(err)
	}
	defer raw.Exec("DELETE FROM search_scan_record WHERE watcherId IN (?,?)", ownTask.ID, otherTask.ID)
	now := time.Now().In(loc)
	yesterday := time.Date(now.Year(), now.Month(), now.Day()-1, 12, 0, 0, 0, loc)
	if err := db.RecordScan(t.Context(), ownTask, string(market.InvalidItems), yesterday); err != nil {
		t.Fatal(err)
	}
	if err := db.RecordScan(t.Context(), otherTask, string(market.FailureOf(nil)), yesterday); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.ExecContext(t.Context(), "INSERT INTO last_phone_search(userEmail,site,watcherId,completedAt)"+
		" VALUES (?,?,?,DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 7 DAY))", newEmail, otherTask.Site, otherTask.ID); err != nil {
		t.Fatal(err)
	}
	stats := call("GET", mobile+"tasks", "", "", nil, 200, "200", token)
	var withRates struct{ Data []mobileSiteTasks }
	if err := json.Unmarshal(stats.Body.Bytes(), &withRates); err != nil || len(withRates.Data) != 2 ||
		withRates.Data[0].YesterdaySuccessRate == nil || *withRates.Data[0].YesterdaySuccessRate != 50 ||
		len(withRates.Data[0].Tasks) != 4 || withRates.Data[1].YesterdaySuccessRate != nil ||
		withRates.Data[0].LastPhoneSearchAt != nil || withRates.Data[1].LastPhoneSearchAt != nil {
		t.Fatalf("unexpected site success rates: %s", stats.Body)
	}
	for _, task := range withRates.Data[0].Tasks {
		switch task.ID {
		case otherTask.ID:
			t.Fatal("another account's task was exposed")
		case ownTask.ID:
			if task.YesterdaySuccessRate == nil || *task.YesterdaySuccessRate != 0 {
				t.Fatalf("failed task must show 0%%: %+v", task)
			}
		default:
			if task.YesterdaySuccessRate != nil {
				t.Fatalf("task without scans has a success rate: %+v", task)
			}
		}
	}
	wantYahoo := map[string]struct {
		category      string
		includesAdult bool
		adultOnly     bool
	}{
		"父分类":   {"26084", true, false},
		"成人分支":  {"26146", true, true},
		"成人子分类": {"2084297892", true, true},
		"普通分类":  {"2084023789", false, false},
	}
	var yahooPhoneTask mobileSearchTask
	for _, task := range groups.Data[0].Tasks {
		want, found := wantYahoo[task.Keyword]
		link, err := url.Parse(task.SearchURL)
		if !found || err != nil || task.ID == "" || task.PhoneSearch || task.IncludesAdultCategory != want.includesAdult ||
			task.AdultOnly != want.adultOnly || task.AdultMode != want.adultOnly || link.Host != "auctions.yahoo.co.jp" ||
			link.Query().Get("p") != task.Keyword || link.Query().Get("auccat") != want.category {
			t.Fatalf("unexpected Yahoo search task: %+v", task)
		}
		if task.Keyword == "普通分类" {
			yahooPhoneTask = task
		}
		delete(wantYahoo, task.Keyword)
	}
	optedInTasks := call("GET", mobile+"tasks?phoneSearch=Yahoo", "", "", nil, 200, "200", token)
	var optedIn struct{ Data []mobileSiteTasks }
	if err := json.Unmarshal(optedInTasks.Body.Bytes(), &optedIn); err != nil || len(optedIn.Data) != 2 ||
		optedIn.Data[0].Site != model.Yahoo || len(optedIn.Data[0].Tasks) != 4 {
		t.Fatalf("unexpected opted-in mobile tasks: %s", optedInTasks.Body)
	}
	for _, task := range optedIn.Data[0].Tasks {
		if !task.PhoneSearch {
			t.Fatal("an opted-in client must be able to open Yahoo auctions")
		}
	}
	var phoneTask, emptyPhoneTask mobileSearchTask
	for _, task := range groups.Data[1].Tasks {
		adult := task.Keyword == "限定 版"
		link, err := url.Parse(task.SearchURL)
		if err != nil || task.ID == "" || !task.PhoneSearch || (!adult && task.Keyword != "通常版") || task.AdultMode != adult || task.AdultOnly != adult ||
			link.Host != "www.suruga-ya.jp" || link.Query().Get("search_word") != task.Keyword ||
			link.Query().Has("is_marketplace") || (link.Query().Get("adult_s") == "3") != adult {
			t.Fatalf("unexpected search task: %+v", task)
		}
		if adult {
			phoneTask = task
		} else {
			emptyPhoneTask = task
		}
	}
	phoneBody := func(pageURL, href string) string {
		t.Helper()
		encoded, err := json.Marshal(struct {
			TaskID string `json:"taskId"`
			market.PhoneSearchPage
		}{TaskID: phoneTask.ID, PhoneSearchPage: market.PhoneSearchPage{PageURL: pageURL, Items: []market.PhoneSearchItem{
			{Href: href, Name: "测试徽章", Image: "//cdn.suruga-ya.jp/database/sample.jpg", Price: "1,000円"},
		}}})
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}
	const productPath = "/product/detail/603012345"
	phoneImport := phoneBody(phoneTask.SearchURL, productPath)
	mailBeforePhone := len(mail.messages)
	otherToken, err := auth.MobileLogin(t.Context(), newEmail, newPassword, connectionCode)
	if err != nil {
		t.Fatal(err)
	}
	defer auth.LogoutMobile(t.Context(), connectionCode, otherToken)
	call("POST", mobile+"phone-search", "application/json", phoneImport, nil, 400, "030503", otherToken)
	wrongPage := phoneTask.SearchURL + "&page=2"
	call("POST", mobile+"phone-search", "application/json", phoneBody(wrongPage, productPath), nil, 400, "040004", token)
	call("POST", mobile+"phone-search", "application/json", phoneBody(phoneTask.SearchURL, "https://example.invalid"+productPath), nil, 400, "040004", token)
	call("POST", mobile+"mode", "application/json", `{"active":false}`, nil, 200, "200", token)
	if last, err := db.LastPhoneSearches(t.Context(), legacyEmail); err != nil || len(last) != 0 {
		t.Fatalf("failed phone execution recorded a completion: %+v (%v)", last, err)
	}
	// A legacy mode-off request must not prevent an upload.
	emptyBody, _ := json.Marshal(map[string]any{"taskId": emptyPhoneTask.ID, "pageUrl": emptyPhoneTask.SearchURL, "items": []market.PhoneSearchItem{}})
	emptyResults := call("POST", mobile+"phone-search", "application/json", string(emptyBody), nil, 200, "200", token)
	if !strings.Contains(emptyResults.Body.String(), `"found":0`) {
		t.Fatalf("unexpected empty phone search response: %s", emptyResults.Body)
	}
	changeCompletedTime := func(id, at string) {
		t.Helper()
		result, err := raw.ExecContext(t.Context(), "UPDATE last_phone_search SET completedAt=? WHERE userEmail=? AND site=? AND watcherId=?",
			at, legacyEmail, model.Surugaya, id)
		if err != nil {
			t.Fatal(err)
		}
		if rows, err := result.RowsAffected(); err != nil || rows != 1 {
			t.Fatalf("expected one recorded phone execution, got %d (%v)", rows, err)
		}
	}
	changeCompletedTime(emptyPhoneTask.ID, "2000-01-01 10:00:00")
	for attempt := range 2 {
		out := call("POST", mobile+"phone-search", "application/json", phoneImport, nil, 200, "200", token)
		if !strings.Contains(out.Body.String(), `"found":1`) {
			t.Fatalf("unexpected phone search response: %s", out.Body)
		}
		if attempt == 0 {
			changeCompletedTime(phoneTask.ID, "2001-01-01 10:00:00")
		}
	}
	refreshedTasks := call("GET", mobile+"tasks", "", "", nil, 200, "200", token)
	var withPhoneTimes struct{ Data []mobileSiteTasks }
	if err := json.Unmarshal(refreshedTasks.Body.Bytes(), &withPhoneTimes); err != nil || len(withPhoneTimes.Data) != 2 ||
		withPhoneTimes.Data[0].LastPhoneSearchAt != nil || withPhoneTimes.Data[1].LastPhoneSearchAt == nil {
		t.Fatalf("unexpected phone search metadata: %s (%v)", refreshedTasks.Body, err)
	}
	for _, task := range withPhoneTimes.Data[1].Tasks {
		completedAt := task.LastPhoneSearchAt
		if completedAt == nil {
			t.Fatalf("successful Surugaya execution has no completion time: %+v", task)
		}
		if task.ID == phoneTask.ID && (!completedAt.After(now.Add(-time.Minute)) ||
			!completedAt.Equal(*withPhoneTimes.Data[1].LastPhoneSearchAt)) {
			t.Fatalf("expected the latest phone search after a repeated extraction: %s", refreshedTasks.Body)
		}
		if task.ID == emptyPhoneTask.ID && !completedAt.Equal(time.Date(2000, time.January, 1, 10, 0, 0, 0, loc)) {
			t.Fatalf("empty search's task time was not kept separately: %s", refreshedTasks.Body)
		}
	}
	discoveries := call("GET", mobile+"products", "", "", nil, 200, "200", token)
	var products struct{ Data []mobileProduct }
	if err := json.Unmarshal(discoveries.Body.Bytes(), &products); err != nil || len(products.Data) != 1 ||
		products.Data[0].URL != "https://www.suruga-ya.jp"+productPath || products.Data[0].Image != "https://cdn.suruga-ya.jp/database/sample.jpg" ||
		products.Data[0].Price != "1,000円" || len(mail.messages) != mailBeforePhone {
		t.Fatalf("phone results must appear once in the app without email: %s", discoveries.Body)
	}
	yahooBody := func(pageURL string) string {
		t.Helper()
		encoded, err := json.Marshal(struct {
			TaskID string     `json:"taskId"`
			Site   model.Site `json:"site"`
			market.PhoneSearchPage
		}{TaskID: yahooPhoneTask.ID, Site: model.Yahoo, PhoneSearchPage: market.PhoneSearchPage{
			PageURL: pageURL, Items: []market.PhoneSearchItem{
				{Href: "/jp/auction/Fixture123", Name: "Test auction", Price: "1200", BuyNow: "1600", BidCount: "2"},
			},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}
	call("POST", mobile+"phone-search", "application/json", yahooBody(yahooPhoneTask.SearchURL), nil, 400, "030503", otherToken)
	call("POST", mobile+"phone-search", "application/json", yahooBody(phoneTask.SearchURL), nil, 400, "040004", token)
	for range 2 {
		out := call("POST", mobile+"phone-search", "application/json", yahooBody(yahooPhoneTask.SearchURL), nil, 200, "200", token)
		if !strings.Contains(out.Body.String(), `"found":1`) {
			t.Fatalf("unexpected Yahoo phone search response: %s", out.Body)
		}
	}
	discoveries = call("GET", mobile+"products", "", "", nil, 200, "200", token)
	if err := json.Unmarshal(discoveries.Body.Bytes(), &products); err != nil || len(products.Data) != 2 || len(mail.messages) != mailBeforePhone {
		t.Fatalf("Yahoo phone result must appear once and send no email: %s", discoveries.Body)
	}
	var foundYahoo bool
	for _, product := range products.Data {
		foundYahoo = foundYahoo || product.Site == model.Yahoo && product.URL == "https://page.auctions.yahoo.co.jp/jp/auction/Fixture123" &&
			product.Price == "1200"
	}
	if !foundYahoo {
		t.Fatal("Yahoo phone result lost its auction URL or price")
	}

	longXianyuTitle := strings.Repeat("界", 284) + "Fixture"
	allPhoneSites := []struct {
		site   model.Site
		schema string
		item   market.PhoneSearchItem
	}{
		{model.Mercari, `{"keyword":"fixture"}`,
			market.PhoneSearchItem{Href: "/item/m123", Name: "Fixture", Price: "1250", Status: "STATUS_ON_SALE"}},
		{model.Mandarake, `{"keyword":"fixture","page":2}`,
			market.PhoneSearchItem{Href: "/order/detailPage/item?itemCode=123", Name: "Fixture", Price: "1,250円"}},
		{model.YahooFleamarket, `{"keyword":"fixture","epoch":2,"notifyExisting":true}`,
			market.PhoneSearchItem{Href: "/item/z123", Name: "Fixture", Price: "1250", Status: "OPEN"}},
		{model.Xianyu, `{"keyword":"fixture","minPrice":12,"notifyExisting":true}`,
			market.PhoneSearchItem{Href: "/item?id=123", Name: "Fixture", Price: "1250"}},
	}
	for _, sample := range allPhoneSites {
		watcher := model.Watcher{Owner: legacyEmail, Site: sample.site, Condition: sample.schema, Schedule: "0 0 31 12 *"}
		if err := service.Register(t.Context(), watcher); err != nil {
			t.Fatal(err)
		}
		watchers, err := service.List(t.Context(), legacyEmail)
		if err != nil {
			t.Fatal(err)
		}
		for _, saved := range watchers {
			if saved.Site == sample.site {
				watcher = saved
				break
			}
		}
		if watcher.ID == "" {
			t.Fatalf("missing %s phone task", sample.site)
		}
		condition, err := model.ReadCondition(sample.site, sample.schema)
		if err != nil {
			t.Fatal(err)
		}
		pageURL := market.SearchURL(sample.site, condition)
		phoneBody := func(items []market.PhoneSearchItem) string {
			t.Helper()
			body, err := json.Marshal(struct {
				TaskID string     `json:"taskId"`
				Site   model.Site `json:"site"`
				market.PhoneSearchPage
			}{TaskID: watcher.ID, Site: sample.site, PhoneSearchPage: market.PhoneSearchPage{
				PageURL: pageURL, Items: items,
			}})
			if err != nil {
				t.Fatal(err)
			}
			return string(body)
		}
		items := []market.PhoneSearchItem{sample.item}
		wantFound := `"found":1`
		if sample.site == model.Xianyu {
			longItem := market.PhoneSearchItem{Href: "/item?id=234", Name: strings.Repeat("界", 21845) + "x", Price: "1250"}
			items = append(items, longItem)
			out := call("POST", mobile+"phone-search", "application/json", phoneBody(items), nil, 400, "040004", token)
			var reply response
			if err := json.Unmarshal(out.Body.Bytes(), &reply); err != nil || reply.Data != nil ||
				reply.Msg != "闲鱼上传的第 2 件商品的 UTF-8 标题超过 65535 字节的存储上限。" {
				t.Fatal("Xianyu response did not identify the invalid title without exposing submitted values")
			}
			var count int
			err := raw.QueryRowContext(t.Context(), "SELECT COUNT(*) FROM xianyu_goods_record WHERE hunterInstanceId=?", watcher.ID).Scan(&count)
			if err != nil || count != 0 {
				t.Fatalf("invalid Xianyu batch wrote %d records: %v", count, err)
			}
			items[1].Name = longXianyuTitle
			wantFound = `"found":2`
		}
		body := phoneBody(items)
		for range 2 {
			out := call("POST", mobile+"phone-search", "application/json", body, nil, 200, "200", token)
			if !strings.Contains(out.Body.String(), wantFound) {
				t.Fatalf("%s did not accept the phone items: %s", sample.site, out.Body)
			}
		}
		if sample.site == model.Xianyu {
			var savedTitle string
			err := raw.QueryRowContext(t.Context(), "SELECT name FROM xianyu_goods_record WHERE hunterInstanceId=? AND id=?", watcher.ID, "234").Scan(&savedTitle)
			if err != nil || savedTitle != longXianyuTitle {
				t.Fatalf("Xianyu record lost the long title: %v", err)
			}
		}
		current, err := db.Watcher(t.Context(), sample.site, watcher.ID)
		if err != nil || current.Initialized {
			t.Fatalf("%s phone import unexpectedly established the scheduled baseline: %v", sample.site, err)
		}
	}
	discoveries = call("GET", mobile+"products", "", "", nil, 200, "200", token)
	if err := json.Unmarshal(discoveries.Body.Bytes(), &products); err != nil || len(products.Data) != 7 || len(mail.messages) != mailBeforePhone {
		t.Fatalf("phone results should include all seven unique items without email: %s", discoveries.Body)
	}
	var foundLongXianyuTitle bool
	for _, product := range products.Data {
		foundLongXianyuTitle = foundLongXianyuTitle || product.Site == model.Xianyu && product.Name == longXianyuTitle
	}
	if !foundLongXianyuTitle {
		t.Fatal("Xianyu discovery lost the long title")
	}
	optedInTasks = call("GET", mobile+"tasks?phoneSearch=Yahoo&phoneSearch=Mercari&phoneSearch=Mandarake&phoneSearch=YahooFleamarket&phoneSearch=Xianyu",
		"", "", nil, 200, "200", token)
	if err := json.Unmarshal(optedInTasks.Body.Bytes(), &optedIn); err != nil || len(optedIn.Data) != 6 {
		t.Fatalf("unexpected all-site phone tasks: %s", optedInTasks.Body)
	}
	for _, group := range optedIn.Data {
		for _, task := range group.Tasks {
			if !task.PhoneSearch {
				t.Fatalf("%s phone support disappeared from opted-in tasks", group.Site)
			}
		}
	}
	grantPath := updatePath + "apk/" + releaseHash
	granted := call("GET", grantPath, "", "", nil, 200, "", token)
	var grant apkGrant
	if err := json.Unmarshal(granted.Body.Bytes(), &grant); err != nil || grant.SHA256 != releaseHash || grant.Bytes != 100 ||
		!strings.HasPrefix(grant.DownloadURL, origin+updatePath+"apks/"+releaseHash+"?") {
		t.Fatal("mobile session could not authorize its APK download")
	}
	call("POST", mobile+"logout", "application/json", `{}`, nil, 200, "200", token)
	call("GET", mobile+"discoveries", "", "", nil, 401, "010102", token)
	call("GET", mobile+"products", "", "", nil, 401, "010102", token)
	call("GET", grantPath, "", "", nil, 401, "", token)
}
