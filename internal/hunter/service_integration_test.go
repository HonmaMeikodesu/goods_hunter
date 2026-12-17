package hunter

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
	"github.com/HonmaMeikodesu/goods_hunter/internal/notify"
	"github.com/HonmaMeikodesu/goods_hunter/internal/problem"
	"github.com/HonmaMeikodesu/goods_hunter/internal/store"
)

type fixtureCollector struct {
	search        func(model.Site, model.Condition) ([]model.Item, error)
	snapshot      model.Snapshot
	fetchSnapshot func(context.Context, model.Condition) (model.Snapshot, error)
	heartbeat     string
}

func (f *fixtureCollector) Search(_ context.Context, site model.Site, c model.Condition) ([]model.Item, error) {
	return f.search(site, c)
}

func (f *fixtureCollector) Snapshot(ctx context.Context, condition model.Condition) (model.Snapshot, error) {
	if f.fetchSnapshot != nil {
		return f.fetchSnapshot(ctx, condition)
	}
	return f.snapshot, nil
}

func (f *fixtureCollector) Check(context.Context) error { return nil }

func (f *fixtureCollector) YahooHeartbeat(context.Context) string { return f.heartbeat }

type fixtureSender struct {
	outbox []notify.Message
}

func (f *fixtureSender) Send(_ context.Context, message notify.Message) error {
	f.outbox = append(f.outbox, message)
	return nil
}

func TestStorageSchedulingAndNotifications(t *testing.T) {
	dsn, cacheURL := os.Getenv("GOODS_HUNTER_TEST_MYSQL_DSN"), os.Getenv("GOODS_HUNTER_TEST_REDIS_URL")
	if dsn == "" || cacheURL == "" {
		t.Skip("set the integration test MySQL DSN and Redis URL")
	}
	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(dsn, location)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	raw, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { raw.Close() })
	options, err := redis.ParseURL(cacheURL)
	if err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(options)
	t.Cleanup(func() { cache.Close() })
	owner := model.NewID() + "@example.invalid"
	ctx := t.Context()
	if err := db.CreateUser(ctx, owner, model.NewID()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = raw.Exec("DELETE FROM `user` WHERE email=?", owner) })

	cfg := config.Config{Location: location, PublicURL: "https://watch.example.invalid",
		Email: config.Email{ContactSystemOwner: "operator@example.invalid"}}
	collector := &fixtureCollector{}
	sender := &fixtureSender{}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	newService := func() *Service {
		s := New(ctx, cfg, db, cache, collector, sender, logger)
		if err := s.Restore(ctx); err != nil {
			t.Fatal(err)
		}
		return s
	}

	// Seed the same MySQL columns used by Midway, including a pending Xianyu
	// row written before its image became available.
	mercariID, xianyuID := model.NewID(), model.NewID()
	seedSQL(t, raw, "INSERT INTO mercari_hunter(hunterInstanceId,userEmail,schedule,searchConditionSchema) VALUES (?,?,?,?)",
		mercariID, owner, "* * * * *", `{"keyword":"Mercari fixture"}`)
	seedSQL(t, raw, "INSERT INTO mercari_goods_record(hunterHunterInstanceId,id,name) VALUES (?,?,?)",
		mercariID, "m123", "Already seen")
	seedSQL(t, raw, "INSERT INTO xianyu_hunter(hunterInstanceId,userEmail,schedule,searchConditionSchema,initialized) VALUES (?,?,?,?,1)",
		xianyuID, owner, "* * * * *", `{"keyword":"Xianyu fixture","minPrice":0}`)
	seedSQL(t, raw, "INSERT INTO xianyu_goods_record(hunterInstanceId,id,name,priceFen,thumbnailImageUrl,itemUrl,notificationPending) VALUES (?,?,?,?,?,?,1)",
		xianyuID, "123", "<商品> 完整标题", 1499, "", "https://www.goofish.com/item?id=123")

	s := newService()
	collector.search = func(site model.Site, _ model.Condition) ([]model.Item, error) {
		if site == model.Xianyu {
			return []model.Item{{ID: "123", Image: "https://img.alicdn.com/fixture.jpg", Amount: 1499}}, nil
		}
		return []model.Item{{ID: "m123", Name: "Already seen"}, {ID: "m456", Name: "New item", Status: "STATUS_ON_SALE",
			URL: "https://jp.mercari.com/item/m456"}}, nil
	}
	run := func(site model.Site, id string) {
		t.Helper()
		j := s.findJob(jobKey{site, id})
		if j == nil {
			t.Fatal("watcher was not restored")
		}
		s.run(ctx, j, j.generation)
	}
	mine := s.discoverySignal(owner)
	other := s.discoverySignal("other@example.invalid")
	type result struct {
		update store.DiscoveryUpdate
		err    error
	}
	waits := make(chan result, 1)
	waitCtx, cancelWait := context.WithTimeout(ctx, 3*time.Second)
	defer cancelWait()
	go func() {
		var after uint64
		update, err := s.WaitForDiscoveries(waitCtx, owner, &after)
		waits <- result{update, err}
	}()
	run(model.Mercari, mercariID)
	run(model.Mercari, mercariID)
	select {
	case <-mine:
	default:
		t.Fatal("new discovery did not wake its account's listeners")
	}
	select {
	case <-other:
		t.Fatal("one account's discovery woke another account's listeners")
	default:
	}
	cursor := expectAlerts(t, db, owner, 0, 1)
	if got := <-waits; got.err != nil || got.update.Cursor != cursor || got.update.Alerts != 1 ||
		len(got.update.Previews) != 1 || got.update.Previews[0].Site != model.Mercari || got.update.Previews[0].Name != "New item" {
		t.Fatalf("waiting App result = %+v (%v)", got.update, got.err)
	}
	var recorded int
	if err := raw.QueryRowContext(ctx, "SELECT COUNT(*) FROM search_scan_record WHERE site=? AND watcherId=? AND outcome='VALID'",
		model.Mercari, mercariID).Scan(&recorded); err != nil || recorded != 2 {
		t.Fatalf("recorded %d Mercari scans for the task, want 2 (error %v)", recorded, err)
	}
	if len(sender.outbox) != 0 {
		t.Fatal("passive Mercari scan sent an email")
	}
	run(model.Xianyu, xianyuID)
	run(model.Xianyu, xianyuID)
	cursor = expectAlerts(t, db, owner, cursor, 1)
	var zero uint64
	batch, err := db.DiscoveryUpdate(ctx, owner, &zero)
	if err != nil || batch.Cursor != cursor || batch.Alerts != 2 || batch.TrackingChange != nil ||
		len(batch.Previews) != 2 || batch.Previews[0].Site != model.Xianyu || batch.Previews[0].Name != "<商品> 完整标题" ||
		batch.Previews[1].Site != model.Mercari || batch.Previews[1].Name != "New item" {
		t.Fatalf("cross-site notification previews = %+v (%v)", batch, err)
	}
	if initial, err := db.DiscoveryUpdate(ctx, owner, nil); err != nil || initial.Cursor != cursor || len(initial.Previews) != 0 {
		t.Fatalf("initial sync replayed old notifications: %+v (%v)", initial, err)
	}
	products, err := db.ActiveProducts(ctx, owner)
	if err != nil || len(products) != 2 || products[0].Item.Image != "https://img.alicdn.com/fixture.jpg" ||
		products[0].Item.SearchPrice(model.Xianyu) != "人民币 ¥14.99" || products[0].Item.Name != "<商品> 完整标题" {
		t.Fatalf("pending Xianyu item was not migrated to the App: %+v (%v)", products, err)
	}

	flea := model.Watcher{Site: model.YahooFleamarket, Owner: owner, Schedule: "* * * * *",
		Condition: `{"keyword":" 缶バッジ ","excludeKeywords":["B","a"]}`}
	if err := s.Register(ctx, flea); err != nil {
		t.Fatal(err)
	}
	list, err := s.List(ctx, owner)
	if err != nil || len(list) != 3 {
		t.Fatalf("unexpected watcher list: %v (%v)", list, err)
	}
	flea.ID = list[1].ID
	if list[1].Site != model.YahooFleamarket {
		t.Fatalf("unexpected watcher order: %v", list)
	}
	collector.search = func(model.Site, model.Condition) ([]model.Item, error) { return nil, market.TargetMismatch }
	run(model.YahooFleamarket, flea.ID)
	assertInitialized(t, db, flea, false)
	current := []model.Item{{ID: "h123", Name: "Skip first baseline", Amount: 500, Status: "OPEN"}}
	collector.search = func(model.Site, model.Condition) ([]model.Item, error) { return current, nil }
	run(model.YahooFleamarket, flea.ID)
	assertInitialized(t, db, flea, true)
	if len(sender.outbox) != 0 || expectAlerts(t, db, owner, cursor, 0) != cursor {
		t.Fatal("first baseline unexpectedly sent a notification")
	}
	current = append(current, model.Item{ID: "h456", Name: "New after baseline", Amount: 850, Status: "OPEN"})
	run(model.YahooFleamarket, flea.ID)
	products, err = db.ActiveProducts(ctx, owner)
	if err != nil || len(products) != 3 || products[0].Item.Name != "New after baseline" {
		t.Fatalf("disconnected App lost a discovery: %+v (%v)", products, err)
	}

	// An offline client can catch up from its previous cursor after a process restart.
	s = newService()
	reconnected, err := s.WaitForDiscoveries(ctx, owner, &cursor)
	if err != nil || reconnected.Alerts != 1 || reconnected.Cursor <= cursor {
		t.Fatalf("reconnect discovery update = %+v (%v)", reconnected, err)
	}
	cursor = reconnected.Cursor
	current = nil
	run(model.YahooFleamarket, flea.ID)
	if len(sender.outbox) != 0 || expectAlerts(t, db, owner, cursor, 0) != cursor {
		t.Fatal("Yahoo!フリマ discovery was duplicated")
	}
	flea.Schedule = "*/20 * * * *"
	flea.Condition = `{"keyword":"缶バッジ","excludeKeywords":[" A ","b","B"]}`
	if err := s.Update(ctx, flea); err != nil {
		t.Fatal(err)
	}
	assertInitialized(t, db, flea, true)

	inFlight := s.findJob(jobKey{flea.Site, flea.ID})
	started, release, completed := make(chan struct{}), make(chan struct{}), make(chan struct{})
	collector.search = func(model.Site, model.Condition) ([]model.Item, error) {
		close(started)
		<-release
		return []model.Item{{ID: "stale-h1", Name: "Stale scan", Amount: 1000, Status: "OPEN"}}, nil
	}
	go func() {
		defer close(completed)
		s.run(ctx, inFlight, inFlight.generation)
	}()
	<-started
	flea.Condition = `{"keyword":"別の缶バッジ"}`
	updateErr := s.Update(ctx, flea)
	close(release)
	<-completed
	if updateErr != nil {
		t.Fatal(updateErr)
	}
	assertInitialized(t, db, flea, false)
	if len(sender.outbox) != 0 || expectAlerts(t, db, owner, cursor, 0) != cursor {
		t.Fatal("stale scan sent a notification after the condition changed")
	}

	detail := model.Watcher{Site: model.Surveillance, Owner: owner, Schedule: "0 * * * *", Condition: `{"type":"mercari","goodId":"m123"}`}
	collector.snapshot = model.Snapshot{ID: "m123", Name: "Fixture", Price: "¥123", Status: "on_sale"}
	if err := s.Register(ctx, detail); err != nil {
		t.Fatal(err)
	}
	if err := s.Register(ctx, detail); err != problem.DuplicateTask {
		t.Fatalf("duplicate surveillance = %v", err)
	}
	list, err = s.List(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range list {
		if w.Site == model.Surveillance {
			detail.ID = w.ID
		}
	}
	collector.snapshot.Price = "¥100"
	run(model.Surveillance, detail.ID)
	collector.snapshot.Status = "sold_out"
	run(model.Surveillance, detail.ID)
	if _, err := db.Watcher(ctx, model.Surveillance, detail.ID); !errors.Is(err, problem.TaskNotFound) {
		t.Fatalf("sold item task is still present: %v", err)
	}
	if len(sender.outbox) != 0 {
		t.Fatal("passive single-item watch sent an email")
	}
	cursor = expectAlerts(t, db, owner, cursor, 2)
	products, err = db.ActiveProducts(ctx, owner)
	if err != nil || len(products) != 5 || products[0].Item.Status != "sold_out" || products[1].Item.Price != "¥123 → ¥100" {
		t.Fatalf("single-item updates were not archived in the App: %+v (%v)", products, err)
	}
	viewed := make([]uint64, 0, len(products))
	for _, product := range products {
		viewed = append(viewed, product.ID)
	}
	if err := db.MarkActiveProductsViewed(ctx, owner, viewed); err != nil {
		t.Fatal(err)
	}
	if expectAlerts(t, db, owner, 0, 0) != cursor {
		t.Fatal("marking discoveries viewed changed the saved cursor")
	}

	checkYahooAlert(t, s, collector, sender)
	checkYesterdayScans(t, s, raw)
	checkActiveSearch(t, s, collector, sender, owner, mercariID, cursor)
	checkPriceTracking(t, s, collector, sender, owner)
	checkStockTracking(t, s, collector, owner)
	checkScheduledCollectors(t, s, owner, mercariID, raw, newService)
}

func checkPriceTracking(t *testing.T, s *Service, collector *fixtureCollector, sender *fixtureSender, owner string) {
	t.Helper()
	ctx := t.Context()
	start, end := "00:30", "08:00"
	legacy := model.Watcher{Site: model.Surveillance, Owner: owner, Schedule: "0 * * * *",
		Condition: `{"type":"yahoo","goodId":"a987654321"}`, FreezeStart: &start, FreezeEnd: &end}
	collector.snapshot = model.Snapshot{ID: "a987654321", Name: "Auction fixture", Price: "¥900", Status: "on_sale"}
	if err := s.Register(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	const link = "https://page.auctions.yahoo.co.jp/jp/auction/a987654321"
	legacyID, err := s.db.DetailWatcherID(ctx, legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.TrackPrice(ctx, owner, link, nil); !errors.Is(err, problem.DuplicateTask) {
		t.Fatalf("adding an App track replaced an existing single-item watch: %v", err)
	}
	if err := s.RemovePriceTrack(ctx, owner, legacyID); !errors.Is(err, problem.TaskNotFound) {
		t.Fatalf("the App removed a separate single-item watch: %v", err)
	}
	old, err := s.db.Watcher(ctx, model.Surveillance, legacyID)
	if err != nil || old.Schedule != legacy.Schedule || old.FreezeStart == nil || old.Condition != legacy.Condition {
		t.Fatalf("App operations changed the single-item watch: %+v (%v)", old, err)
	}
	if err := s.Delete(ctx, model.Surveillance, legacyID, owner); err != nil {
		t.Fatal(err)
	}
	initial, err := s.db.DiscoveryUpdate(ctx, owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	outbox := len(sender.outbox)

	type quote struct {
		price string
		err   error
	}
	quotes := make(chan quote, 1)
	collector.fetchSnapshot = func(ctx context.Context, _ model.Condition) (model.Snapshot, error) {
		select {
		case q := <-quotes:
			return model.Snapshot{ID: "a987654321", Name: "Auction fixture", Price: q.price, Status: "on_sale"}, q.err
		case <-ctx.Done():
			return model.Snapshot{}, ctx.Err()
		}
	}
	quotes <- quote{price: "¥1000"}
	if err := s.TrackPrice(ctx, owner, link, nil); err != nil {
		t.Fatal(err)
	}
	id, err := s.db.DetailWatcherID(ctx, legacy)
	if err != nil || id == legacyID {
		t.Fatalf("could not find the new App tracking record: %q (%v)", id, err)
	}
	j := s.findJob(jobKey{model.Surveillance, id})
	deadline := time.Now().Add(3 * time.Second)
	for {
		tracked, err := s.db.Watcher(ctx, model.Surveillance, id)
		var snapshot model.Snapshot
		if err == nil && tracked.Snapshot != nil && json.Unmarshal([]byte(*tracked.Snapshot), &snapshot) == nil &&
			snapshot.Price == "¥1000" && len(j.slot) == 0 {
			if tracked.Schedule != "*/2 * * * *" || tracked.FreezeStart != nil || tracked.FreezeEnd != nil {
				t.Fatalf("unexpected schedule or freeze period for the new App track: %+v", tracked)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no initial quote on the new App track: %+v (%v)", tracked, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	cursor := expectAlerts(t, s.db, owner, initial.Cursor, 0)
	if cursor != initial.Cursor {
		t.Fatal("reading the new baseline produced a discovery")
	}
	if err := s.TrackPrice(ctx, owner, link+"?ref=test", nil); err != nil {
		t.Fatal(err)
	}
	before, err := s.db.Watcher(ctx, model.Surveillance, id)
	if err != nil || before.Snapshot == nil {
		t.Fatalf("no price baseline before interval edit: %+v (%v)", before, err)
	}
	if err := s.SetPriceTrackInterval(ctx, "another@example.invalid", id, 7); !errors.Is(err, problem.TaskPermission) {
		t.Fatalf("another account changed the interval: %v", err)
	}
	if err := s.SetPriceTrackInterval(ctx, owner, id, 7); err != nil {
		t.Fatal(err)
	}
	after, err := s.db.Watcher(ctx, model.Surveillance, id)
	if err != nil || after.Schedule != "@every 7m" || after.Snapshot == nil || *after.Snapshot != *before.Snapshot {
		t.Fatalf("interval edit lost the price baseline or interval: %+v (%v)", after, err)
	}
	restored := New(ctx, s.cfg, s.db, s.cache, collector, sender, s.logger)
	if err := restored.Restore(ctx); err != nil {
		t.Fatal(err)
	}
	reloadedJob := restored.findJob(j.key)
	nearHour := time.Date(2026, 12, 8, 18, 57, 0, 0, s.cfg.Location)
	if reloadedJob == nil || reloadedJob.entry == 0 ||
		!restored.cron.Entry(reloadedJob.entry).Schedule.Next(nearHour).Equal(nearHour.Add(7*time.Minute)) {
		t.Fatal("the seven-minute interval was not restored across the hour")
	}
	for _, q := range []quote{{price: "¥1000"}, {err: market.FetchTimeout}, {price: "¥1000"}} {
		quotes <- q
		s.run(ctx, j, j.generation)
		if expectAlerts(t, s.db, owner, cursor, 0) != cursor {
			t.Fatal("an unchanged or unreadable price produced a discovery")
		}
	}
	quotes <- quote{price: "¥1200"}
	s.run(ctx, j, j.generation)
	update, err := s.db.DiscoveryUpdate(ctx, owner, &cursor)
	if err != nil || update.Alerts != 1 || update.TrackingChange == nil || update.TrackingChange.Site != model.Yahoo ||
		len(update.Previews) != 1 || update.Previews[0] != *update.TrackingChange || !update.Previews[0].PriceChange ||
		update.TrackingChange.Name != "Auction fixture" || update.TrackingChange.Price != "¥1000 → ¥1200" {
		t.Fatalf("auction update = %+v (%v)", update, err)
	}
	quotes <- quote{price: "¥800"}
	s.run(ctx, j, j.generation)
	expectAlerts(t, s.db, owner, update.Cursor, 1)
	if len(sender.outbox) != outbox {
		t.Fatal("App price tracking sent mail")
	}
}

func checkStockTracking(t *testing.T, s *Service, collector *fixtureCollector, owner string) {
	t.Helper()
	ctx := t.Context()
	const itemID = "871143009"
	const link = "https://www.suruga-ya.jp/product/detail/" + itemID
	type reading struct {
		status, price string
		err           error
	}
	readings := make(chan reading, 1)
	collector.fetchSnapshot = func(ctx context.Context, condition model.Condition) (model.Snapshot, error) {
		select {
		case observation := <-readings:
			return model.Snapshot{ID: condition.GoodID, Name: "Surugaya fixture", Price: observation.price,
				Status: observation.status}, observation.err
		case <-ctx.Done():
			return model.Snapshot{}, ctx.Err()
		}
	}
	before, err := s.db.DiscoveryUpdate(ctx, owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	readings <- reading{status: model.ListingSoldOut}
	if err := s.TrackPrice(ctx, owner, link, nil); err != nil {
		t.Fatal(err)
	}
	id, err := s.db.DetailWatcherID(ctx, model.Watcher{Owner: owner,
		Condition: `{"type":"surugaya","goodId":"871143009"}`})
	if err != nil {
		t.Fatal(err)
	}
	j := s.findJob(jobKey{model.Surveillance, id})
	deadline := time.Now().Add(3 * time.Second)
	for {
		w, err := s.db.Watcher(ctx, model.Surveillance, id)
		var snapshot model.Snapshot
		if err == nil && w.Snapshot != nil && json.Unmarshal([]byte(*w.Snapshot), &snapshot) == nil &&
			snapshot.Status == model.ListingSoldOut && len(j.slot) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no sold-out baseline: %+v (%v)", w, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	cursor := before.Cursor
	if expectAlerts(t, s.db, owner, cursor, 0) != cursor {
		t.Fatal("an initially sold-out listing sent a notification")
	}
	for _, step := range []struct {
		next   reading
		change model.AvailabilityChange
		price  string
	}{
		{next: reading{err: market.FetchTimeout}},
		{next: reading{status: model.ListingSoldOut}},
		{reading{status: model.ListingOnSale}, model.ListingRestocked, ""},
		{next: reading{status: model.ListingOnSale, price: "¥7200"}},
		{reading{status: model.ListingSoldOut}, model.ListingBecameUnavailable, ""},
		{next: reading{status: model.ListingSoldOut}},
		{reading{status: model.ListingOnSale, price: "¥7200"}, model.ListingRestocked, "¥7200"},
		{reading{status: model.ListingSoldOut}, model.ListingBecameUnavailable, ""},
		{reading{status: model.ListingOnSale, price: "¥6500"}, model.ListingRestocked, "¥7200 → ¥6500"},
	} {
		readings <- step.next
		s.run(ctx, j, j.generation)
		if step.change == "" {
			if expectAlerts(t, s.db, owner, cursor, 0) != cursor {
				t.Fatal("a repeated or unreadable inventory state generated a discovery")
			}
			continue
		}
		update, err := s.db.DiscoveryUpdate(ctx, owner, &cursor)
		if err != nil || update.Alerts != 1 || update.Cursor <= cursor || update.TrackingChange == nil ||
			update.TrackingChange.Site != model.Surugaya || update.TrackingChange.AvailabilityChange != step.change ||
			update.TrackingChange.Price != step.price {
			t.Fatalf("stock update after %+v = %+v (%v)", step, update, err)
		}
		cursor = update.Cursor
	}
	batch, err := s.db.DiscoveryUpdate(ctx, owner, &before.Cursor)
	if err != nil || batch.Alerts != 5 || batch.Cursor != cursor || batch.TrackingChange == nil ||
		len(batch.Previews) != 5 || batch.Previews[0] != *batch.TrackingChange ||
		batch.TrackingChange.AvailabilityChange != model.ListingRestocked {
		t.Fatalf("reconnect lost a status transition or its preview: %+v (%v)", batch, err)
	}
	var zero uint64
	all, err := s.db.DiscoveryUpdate(ctx, owner, &zero)
	if err != nil || all.Alerts <= 5 || len(all.Previews) != 5 || all.Cursor != cursor ||
		all.Previews[0].AvailabilityChange != model.ListingRestocked {
		t.Fatalf("large reconnect batch lost its count, cursor or stock preview: %+v (%v)", all, err)
	}
	products, err := s.ActiveProducts(ctx, owner)
	if err != nil || len(products) == 0 || !products[0].Item.PriceChange ||
		products[0].Item.AvailabilityChange != model.ListingRestocked || products[0].Item.URL != link {
		t.Fatalf("the restock and new price did not produce one product update: %+v (%v)", products, err)
	}
	if _, err := s.db.Watcher(ctx, model.Surveillance, id); err != nil {
		t.Fatalf("availability changes removed the watch: %v", err)
	}
}

func expectAlerts(t *testing.T, db *store.Store, owner string, after uint64, want int) uint64 {
	t.Helper()
	update, err := db.DiscoveryUpdate(t.Context(), owner, &after)
	if err != nil || update.Alerts != want || len(update.Previews) != min(want, 5) || (want > 0 && update.Cursor <= after) {
		t.Fatalf("discovery update after %d = %+v, want %d alerts (%v)", after, update, want, err)
	}
	return update.Cursor
}

func checkActiveSearch(t *testing.T, s *Service, collector *fixtureCollector, sender *fixtureSender, owner, mercariID string, cursor uint64) {
	t.Helper()
	ctx := t.Context()
	if err := s.Register(ctx, model.Watcher{Site: model.Mercari, Owner: owner, Schedule: "* * * * *",
		Condition: `{"keyword":"overlapping query"}`}); err != nil {
		t.Fatal(err)
	}
	outbox := len(sender.outbox)
	var mercariCalls atomic.Int32
	var fail atomic.Bool
	fail.Store(true)
	collector.search = func(site model.Site, _ model.Condition) ([]model.Item, error) {
		switch site {
		case model.Mercari:
			mercariCalls.Add(1)
			return []model.Item{{ID: "m-app", Name: "Shared discovery", Image: "https://example.invalid/figure.jpg"}}, nil
		case model.Xianyu:
			if fail.Load() {
				return nil, market.ConnectionClosed
			}
			return []model.Item{{ID: "456", Name: "Retried discovery", Amount: 2500}}, nil
		default:
			return nil, nil
		}
	}
	if _, err := s.StartScan(ctx, owner, ""); err != nil {
		t.Fatal(err)
	}
	done := waitForScans(t, s, owner)
	if len(done.Sites) != 3 || done.Sites[0].Succeeded != 2 || done.Sites[2].Failed != 1 ||
		done.Sites[2].Error != market.Labels[market.ConnectionClosed] {
		t.Fatalf("unexpected partial result: %+v", done)
	}
	products, err := s.ActiveProducts(ctx, owner)
	if err != nil || len(products) != 1 || products[0].Item.Image != "https://example.invalid/figure.jpg" {
		t.Fatalf("overlapping tasks did not retain one image-backed item: %v, %v", products, err)
	}
	firstID := products[0].ID
	fail.Store(false)
	if _, err := s.StartScan(ctx, owner, model.Xianyu); err != nil {
		t.Fatal(err)
	}
	done = waitForScans(t, s, owner)
	if done.Sites[2].Succeeded != 1 || done.Sites[2].Failed != 0 || mercariCalls.Load() != 2 {
		t.Fatalf("retry affected other sites: %+v (%d Mercari scans)", done, mercariCalls.Load())
	}
	if err := s.MarkActiveProductsViewed(ctx, "different@example.invalid", []uint64{firstID}); err != nil {
		t.Fatal(err)
	}
	if products, err = s.ActiveProducts(ctx, owner); err != nil || len(products) != 2 {
		t.Fatalf("unexpected products after retry: %v, %v", products, err)
	}
	if err := s.MarkActiveProductsViewed(ctx, owner, []uint64{firstID}); err != nil {
		t.Fatal(err)
	}
	if products, err = s.ActiveProducts(ctx, owner); err != nil || len(products) != 1 || products[0].Site != model.Xianyu {
		t.Fatalf("viewed operation changed the wrong discoveries: %v, %v", products, err)
	}

	job := s.findJob(jobKey{model.Mercari, mercariID})
	collector.search = func(model.Site, model.Condition) ([]model.Item, error) {
		return []model.Item{{ID: "m-scheduled-app", Name: "Scheduled discovery"}}, nil
	}
	s.run(ctx, job, job.generation)
	if products, err = s.ActiveProducts(ctx, owner); err != nil || len(products) != 2 || len(sender.outbox) != outbox {
		t.Fatalf("scheduled scan did not deliver to the app: %v, %v", products, err)
	}
	update, err := s.db.DiscoveryUpdate(ctx, owner, &cursor)
	if err != nil || update.Alerts != 1 || len(update.Previews) != 1 || update.Previews[0].Name != "Scheduled discovery" {
		t.Fatalf("notification included manual results: %+v (%v)", update, err)
	}
	cursor = update.Cursor
	collector.search = func(model.Site, model.Condition) ([]model.Item, error) {
		return []model.Item{{ID: "m-scheduled-app", Name: "Previously discovered"}, {ID: "m-passive", Name: "Passive discovery"}}, nil
	}
	s.run(ctx, job, job.generation)
	expectAlerts(t, s.db, owner, cursor, 1)
	if len(sender.outbox) != outbox {
		t.Fatal("scheduled scan sent email")
	}
}

func waitForScans(t *testing.T, s *Service, owner string) ActiveState {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		state := s.ActiveState(owner)
		running := false
		for _, status := range state.Sites {
			running = running || status.Running
		}
		if !running {
			return state
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("manual scans did not finish")
	return ActiveState{}
}

func seedSQL(t *testing.T, db *sql.DB, statement string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(t.Context(), statement, args...); err != nil {
		t.Fatal(err)
	}
}

func assertInitialized(t *testing.T, db *store.Store, w model.Watcher, want bool) {
	t.Helper()
	watcher, err := db.Watcher(t.Context(), w.Site, w.ID)
	if err != nil || watcher.Initialized != want {
		t.Fatalf("baseline initialized = %v, want %v (error %v)", watcher.Initialized, want, err)
	}
}

func checkYahooAlert(t *testing.T, s *Service, collector *fixtureCollector, sender *fixtureSender) {
	t.Helper()
	ctx := t.Context()
	if err := s.cache.Del(ctx, yahooAlertKey).Err(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.cache.Del(context.Background(), yahooAlertKey).Err() })
	begin := len(sender.outbox)
	for _, reason := range []string{string(market.CollectorRequestFailed), "NEEDS_LOGIN", "OK", "COOKIES_EXPIRED"} {
		collector.heartbeat = reason
		s.checkYahoo(ctx)
	}
	if len(sender.outbox) != begin+1 || sender.outbox[begin].Subject != "Yahoo session needs login" ||
		!strings.Contains(sender.outbox[begin].Text, "(NEEDS_LOGIN)") {
		t.Fatal("Yahoo session alert misclassified or repeated")
	}
}

func checkYesterdayScans(t *testing.T, s *Service, raw *sql.DB) {
	t.Helper()
	ctx := t.Context()
	today := time.Date(2035, 7, 22, 0, 0, 0, 0, s.cfg.Location)
	yesterday := today.AddDate(0, 0, -1)
	first := model.Watcher{Site: model.Yahoo, ID: model.NewID()}
	second := model.Watcher{Site: model.Yahoo, ID: model.NewID()}
	legacy, err := raw.ExecContext(ctx, "INSERT INTO search_scan_record(site,outcome,completedAt) VALUES (?,?,?)",
		model.Yahoo, "VALID", "2035-07-21 12:00:00")
	if err != nil {
		t.Fatal(err)
	}
	legacyID, err := legacy.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = raw.Exec("DELETE FROM search_scan_record WHERE id=? OR watcherId IN (?,?)", legacyID, first.ID, second.ID)
	})
	for _, record := range []struct {
		watcher model.Watcher
		at      time.Time
		outcome string
	}{
		{first, yesterday.Add(-time.Nanosecond), "INVALID_ITEMS"},
		{first, yesterday, "VALID"},
		{second, yesterday.Add(time.Hour), "SEARCH_TIMEOUT"},
		{first, yesterday.Add(22 * time.Hour), "CONNECTION_CLOSED"},
		{first, today.Add(-time.Nanosecond), "VALID"},
		{first, today, "INVALID_ITEMS"},
	} {
		if err := s.db.RecordScan(ctx, record.watcher, record.outcome, record.at); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := s.YesterdayScanCounts(ctx, today.UTC().Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	yahoo := counts[model.Yahoo]
	if yahoo.Overall != (store.ScanCount{Total: 5, Succeeded: 3}) ||
		yahoo.Tasks[first.ID] != (store.ScanCount{Total: 3, Succeeded: 2}) ||
		yahoo.Tasks[second.ID] != (store.ScanCount{Total: 1, Succeeded: 0}) || len(yahoo.Tasks) != 2 {
		t.Fatalf("unexpected counts for yesterday: %+v", yahoo)
	}
}

func TestFreezeAcrossMidnight(t *testing.T) {
	start, end := "23:30:00", "08:00:00"
	w := model.Watcher{FreezeStart: &start, FreezeEnd: &end}
	for _, tc := range []struct {
		hour, minute int
		want         bool
	}{{23, 29, false}, {23, 30, true}, {0, 15, true}, {7, 59, true}, {8, 0, false}} {
		now := time.Date(2026, 11, 20, tc.hour, tc.minute, 0, 0, time.UTC)
		if got := frozen(w, now); got != tc.want {
			t.Errorf("frozen at %s = %v, want %v", now.Format("15:04"), got, tc.want)
		}
	}
}

func checkScheduledCollectors(t *testing.T, s *Service, owner, mercariID string, raw *sql.DB, restore func() *Service) {
	t.Helper()
	ctx := t.Context()
	if err := s.SwitchCollector(ctx, owner, config.CollectorPhone); err != nil {
		t.Fatal(err)
	}
	s = restore()
	if s.ScheduledCollector(owner).Backend != config.CollectorPhone {
		t.Fatal("lost phone choice on restart")
	}
	initial, err := s.db.DiscoveryUpdate(ctx, owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	search := s.findJob(jobKey{model.Mercari, mercariID})
	tick := func() { s.run(ctx, search, search.generation) }
	tick()
	var misses int
	if err := raw.QueryRow("SELECT COUNT(*) FROM search_scan_record WHERE watcherId=? AND outcome='PHONE_OFFLINE'", mercariID).Scan(&misses); err != nil || misses != 1 {
		t.Fatalf("offline count: %d %v", misses, err)
	}
	result := func(work PhoneWork) PhoneResult {
		if work.Site != model.Mercari || work.Detail {
			t.Fatal("wrong job")
		}
		item := market.PhoneSearchItem{Href: "/item/m6789876", Name: "Scheduled", Price: "1300", Status: "STATUS_ON_SALE"}
		return PhoneResult{PhoneSearchPage: market.PhoneSearchPage{PageURL: work.URL, Items: []market.PhoneSearchItem{item, item}}}
	}
	phoneExchange(t, s, owner, tick, result)
	phoneExchange(t, s, owner, tick, result)
	cursor := expectAlerts(t, s.db, owner, initial.Cursor, 1)
	if last, err := s.LastPhoneSearches(ctx, owner); err != nil || last[model.Mercari][mercariID].IsZero() {
		t.Fatal("scheduled task did not register phone completion")
	}
	watchers, err := s.List(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	var track model.Watcher
	for _, w := range watchers {
		if w.Site == model.Surveillance && strings.Contains(w.Condition, "surugaya") {
			track = w
		}
	}
	if track.ID == "" {
		t.Fatal("missing Surugaya track")
	}
	j := s.findJob(jobKey{model.Surveillance, track.ID})
	trackTick := func() { s.run(ctx, j, j.generation) }
	phoneExchange(t, s, owner, trackTick, func(work PhoneWork) PhoneResult {
		if !work.Detail || work.Site != model.Surugaya {
			t.Fatal("incorrect detail job")
		}
		return PhoneResult{PhoneSearchPage: market.PhoneSearchPage{PageURL: work.URL}, Detail: &market.PhoneDetail{Name: "figure", Price: "￥5,000"}}
	})
	cursor = expectAlerts(t, s.db, owner, cursor, 1)
	s = restore()
	j = s.findJob(jobKey{model.Surveillance, track.ID})
	trackTick()
	w, err := s.db.Watcher(ctx, track.Site, track.ID)
	var snap model.Snapshot
	if err != nil || w.Snapshot == nil || json.Unmarshal([]byte(*w.Snapshot), &snap) != nil || snap.Price != "¥5000" || snap.ReadError == "" || snap.Status != model.ListingOnSale {
		t.Fatal("offline tick damaged a price or availability")
	}
	expectAlerts(t, s.db, owner, cursor, 0)
	hosted := config.Collector{PageURL: testCollectorServer(t, "page").URL,
		YahooFleamarketURL: testCollectorServer(t, "yahooFleamarket").URL, XianyuURL: testCollectorServer(t, "xianyu").URL}
	broken := hosted
	broken.XianyuURL = hosted.PageURL
	s.collector = market.New(broken, config.Yahoo{})
	if err := s.SwitchCollector(ctx, owner, config.CollectorSelfHosted); !errors.Is(err, problem.ContainerUnavailable) ||
		s.ScheduledCollector(owner).Backend != config.CollectorPhone || restore().ScheduledCollector(owner).Backend != config.CollectorPhone {
		t.Fatal("misrouted collector replaced the working phone preference")
	}
	s.collector = market.New(hosted, config.Yahoo{})
	checkSwitchAwayFromPhone(t, s, owner)
	if restore().ScheduledCollector(owner).Backend != config.CollectorSelfHosted {
		t.Fatal("container selection was not restored")
	}
}

func checkSwitchAwayFromPhone(t *testing.T, s *Service, owner string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	first := startPhonePoll(t, ctx, s, owner)
	done := make(chan error, 1)
	go func() {
		_, err := s.dispatch(owner).Search(ctx, model.Mercari, model.Condition{Keyword: "fixture"})
		done <- err
	}()
	work := <-first
	if work.RunID == "" {
		t.Fatal("phone did not receive the in-flight search")
	}
	waiting := startPhonePoll(t, ctx, s, owner)
	if err := s.SwitchCollector(ctx, owner, config.CollectorSelfHosted); err != nil || s.dispatch(owner) != s.collector {
		t.Fatalf("container switch: %v", err)
	}
	if next := <-waiting; next.Enabled || ctx.Err() != nil || s.ScheduledCollector(owner).PhoneOnline {
		t.Fatal("a waiting phone was not disconnected on switch")
	}
	if err := <-done; !errors.Is(err, market.PhoneOffline) {
		t.Fatalf("in-flight search on switch: %v", err)
	}
	if err := s.PhoneResult(owner, PhoneResult{RunID: work.RunID}); !errors.Is(err, problem.TaskNotFound) {
		t.Fatal("accepted phone result after switch")
	}
}
