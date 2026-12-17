package market

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func fakeCollector(t *testing.T, serve func(*http.Request) (int, any)) *Client {
	t.Helper()
	endpoints := config.Collector{Backend: config.CollectorSelfHosted, PageURL: "http://127.0.0.1:19000/direct",
		YahooFleamarketURL: "http://127.0.0.1:19001/flea/search", XianyuURL: "http://127.0.0.1:19002/xianyu/search"}
	c := New(endpoints, config.Yahoo{})
	if c.http.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("collector traffic must connect directly")
	}
	c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" ||
			r.Header.Get("Authorization") != "" || r.Header.Get("X-Acs-Date") != "" {
			t.Fatalf("unexpected collector request %s %s", r.Method, r.URL)
		}
		defer r.Body.Close()
		status, result := serve(r)
		raw, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(string(raw)))}, nil
	})
	return c
}

func condition(t *testing.T, site model.Site, schema string) model.Condition {
	t.Helper()
	value, err := model.ReadCondition(site, schema)
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func TestAuthorizationMatchesAliCloudUtility(t *testing.T) {
	target, err := url.Parse("https://fc.example.net/2016-08-15/proxy/invokes/$LATEST?qualifier=LATEST&x=a%20b")
	if err != nil {
		t.Fatal(err)
	}
	actual := authorization(target, "2026-08-23T00:00:00.000Z", "test-key", "test-secret")
	want := "ACS3-HMAC-SHA256 Credential=test-key,SignedHeaders=content-type;x-acs-date,Signature=e526e825fa7f418c98d130e72ce4f4a0e8f3ef8f0e06f0c8083da00518c8bdaf"
	if actual != want {
		t.Fatalf("signature = %q, want %q", actual, want)
	}
}

func TestFCCollectorSignsRequests(t *testing.T) {
	const endpoint = "https://fc.example.net/invoke?qualifier=LATEST"
	c := New(config.Collector{
		Backend: config.CollectorFC, PageURL: endpoint, AccessKeyID: "fixture-key", AccessKeySecret: "fixture-secret",
	}, config.Yahoo{})
	c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		date := r.Header.Get("X-Acs-Date")
		if r.URL.String() != endpoint || r.Method != http.MethodPost || date == "" ||
			r.Header.Get("Authorization") != authorization(r.URL, date, "fixture-key", "fixture-secret") {
			t.Fatal("invalid FC request")
		}
		defer r.Body.Close()
		return &http.Response{StatusCode: http.StatusGatewayTimeout, Body: http.NoBody}, nil
	})
	if _, err := c.render(t.Context(), htmlRequest{TargetURL: "https://site.example"}); !errors.Is(err, FCTimeout) {
		t.Fatalf("FC returned %v, want %s", err, FCTimeout)
	}
}

func TestCollectorCheckDetectsMisroutedTunnel(t *testing.T) {
	c := New(config.Collector{Backend: config.CollectorSelfHosted, PageURL: "http://127.0.0.1:19000/",
		YahooFleamarketURL: "http://127.0.0.1:19001/search", XianyuURL: "http://127.0.0.1:19002/search"}, config.Yahoo{})
	sources := map[string]string{"19000": "page", "19001": "yahooFleamarket", "19002": "xianyu"}
	c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodGet || r.URL.Path != "/health" || r.Body != nil {
			t.Fatalf("unexpected health request %s %s", r.Method, r.URL)
		}
		raw, err := json.Marshal(map[string]any{"success": true, "source": sources[r.URL.Port()]})
		if err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(string(raw)))}, nil
	})
	if err := c.Check(t.Context()); err != nil {
		t.Fatal(err)
	}
	c.endpoints.XianyuURL = c.endpoints.YahooFleamarketURL
	if err := c.Check(t.Context()); !errors.Is(err, InvalidResponse) {
		t.Fatalf("misrouted health check = %v, want %s", err, InvalidResponse)
	}
	c.endpoints.XianyuURL = "http://collector.example/search"
	if err := c.Check(t.Context()); !errors.Is(err, CollectorConfiguration) {
		t.Fatalf("unsafe HTTP endpoint = %v, want %s", err, CollectorConfiguration)
	}
}

func TestSearchURLPreservesKeywordAndSiteOptions(t *testing.T) {
	const keyword = "面码+/谷子 & #2"
	for _, tc := range []struct {
		site   model.Site
		schema string
		host   string
		path   string
		query  map[string]string
	}{
		{model.Mercari, `{"keyword":"` + keyword + `"}`, "jp.mercari.com", "/search",
			map[string]string{"keyword": keyword, "sort": "created_time", "order": "desc"}},
		{model.Yahoo, `{"keyword":"` + keyword + `","category":26084,"epoch":2}`, "auctions.yahoo.co.jp", "/search/search",
			map[string]string{"p": keyword, "auccat": "26084", "b": "1"}},
		{model.Surugaya, `{"keyword":"` + keyword + `","adultMode":true,"adultOnly":true,"category":"10"}`, "www.suruga-ya.jp", "/search",
			map[string]string{"search_word": keyword, "category": "10", "adult_s": "3"}},
		{model.Surugaya, `{"keyword":"` + keyword + `","adultOnly":true}`, "www.suruga-ya.jp", "/search",
			map[string]string{"search_word": keyword, "adult_s": ""}},
		{model.Mandarake, `{"keyword":"` + keyword + `","page":2}`, "order.mandarake.co.jp", "/order/listPage/list",
			map[string]string{"keyword": keyword, "page": "2"}},
		{model.YahooFleamarket, `{"keyword":"` + keyword + `"}`, "paypayfleamarket.yahoo.co.jp", "/search/" + keyword,
			map[string]string{"open": "1", "sort": "openTime", "order": "desc", "page": "1"}},
		{model.Xianyu, `{"keyword":"` + keyword + `"}`, "www.goofish.com", "/search",
			map[string]string{"q": keyword}},
	} {
		t.Run(string(tc.site), func(t *testing.T) {
			link := SearchURL(tc.site, condition(t, tc.site, tc.schema))
			target, err := url.Parse(link)
			if err != nil || target.Scheme != "https" || target.Host != tc.host || target.Path != tc.path || target.Fragment != "" || target.User != nil {
				t.Fatalf("unexpected search link: %q (%v)", link, err)
			}
			if tc.site == model.YahooFleamarket && strings.Count(target.EscapedPath(), "/") != 2 {
				t.Fatalf("keyword must stay in a single path segment: %q", link)
			}
			for key, want := range tc.query {
				if got := target.Query().Get(key); got != want {
					t.Errorf("%s = %q, want %q", key, got, want)
				}
			}
		})
	}
}

func TestSurugayaPhoneSearchDefaultsToAllListings(t *testing.T) {
	const keyword = "测试 版+徽章"
	for _, mode := range []struct {
		name, schema, pageQuery string
	}{
		{"adult-mode", `{"keyword":"` + keyword + `","adultMode":true}`, "category="},
		{"adult-only", `{"keyword":"` + keyword + `","adultMode":true,"adultOnly":true,"category":"110000"}`, "category=110000&adult_s=3"},
	} {
		t.Run(mode.name, func(t *testing.T) {
			saved := condition(t, model.Surugaya, mode.schema)
			pageURL := surugayaURL + "/search?search_word=" + url.QueryEscape(keyword) +
				"&rankBy=modificationTime:descending&" + mode.pageQuery
			for _, tc := range []struct {
				name, suffix string
				want         error
			}{
				{"all-listings", "", nil},
				{"marketplace-priority", "&is_marketplace=1", TargetMismatch},
				{"duplicate-priority", "&is_marketplace=&is_marketplace=", TargetMismatch},
				{"another-page", "&page=2", TargetMismatch},
			} {
				t.Run(tc.name, func(t *testing.T) {
					_, err := SurugayaPhoneItems(saved, PhoneSearchPage{
						PageURL: pageURL + tc.suffix,
						Items:   []PhoneSearchItem{},
					})
					if err != tc.want {
						t.Fatalf("phone search validation = %v, want %v", err, tc.want)
					}
				})
			}
			request, err := searchRequest(model.Surugaya, saved, 2, nil)
			if err != nil {
				t.Fatal(err)
			}
			link, err := url.Parse(request.TargetURL)
			if err != nil {
				t.Fatal(err)
			}
			if query := link.Query(); query.Get("is_marketplace") != "0" || query.Get("page") != "2" {
				t.Fatalf("unexpected collector search query: %v", query)
			}
		})
	}
}

func TestSurugayaPhoneSearchKeepsShopOffersSeparate(t *testing.T) {
	const detail = "/product/detail/Sample123"
	const offers = "/product/other/Sample123"
	saved := condition(t, model.Surugaya, `{"keyword":"sample","adultMode":true}`)
	page := PhoneSearchPage{
		PageURL: SearchURL(model.Surugaya, saved),
		Items: []PhoneSearchItem{
			{Href: detail, Name: "Official item"},
			{Href: offers, Name: "Other shop offers"},
			{Href: offers, Name: "Other shop offers"},
		},
	}
	items, err := SurugayaPhoneItems(saved, page)
	if err != nil || len(items) != 2 {
		t.Fatalf("mixed phone page: got %d items, error %v", len(items), err)
	}
	for i, href := range []string{detail, offers} {
		if items[i].ID != href || items[i].URL != surugayaURL+href {
			t.Errorf("item %d: got ID %q and URL %q", i, items[i].ID, items[i].URL)
		}
	}
	for _, path := range []string{
		"/product/cart/Sample123",
		"/product/other/Sample123/extra",
		"http://www.suruga-ya.jp" + offers,
		"https://example.test" + offers,
	} {
		page.Items = []PhoneSearchItem{{Href: path, Name: "Invalid link"}}
		if _, err := SurugayaPhoneItems(saved, page); err != InvalidItems {
			t.Errorf("invalid phone link %q: got %v, want InvalidItems", path, err)
		}
	}
}

func TestSurugayaSearchParsesPageWithShopOffers(t *testing.T) {
	// Match the first-page layout with 21 detail links and 3 other shop links.
	var fixture strings.Builder
	fixture.WriteString(`<div id="search_result"><div class="item_box">`)
	for i := 1; i <= 24; i++ {
		route := "detail"
		switch i {
		case 6, 15, 18:
			route = "other"
		}
		fmt.Fprintf(&fixture, `
			<div class="item">
				<div class="item_detail">
					<h3 class="title product-name"><a href="/product/%s/Sample%d">Item %d</a></h3>
				</div>
			</div>`, route, i, i)
	}
	fixture.WriteString(`</div></div>`)
	pageHTML := fixture.String()
	client := fakeCollector(t, func(r *http.Request) (int, any) {
		var payload htmlRequest
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		return http.StatusOK, map[string]any{"success": true, "content": pageHTML, "url": payload.TargetURL}
	})
	saved := condition(t, model.Surugaya, `{"keyword":"sample","adultMode":true}`)
	items, err := client.Search(t.Context(), model.Surugaya, saved)
	if err != nil || len(items) != 24 {
		t.Fatalf("mixed Surugaya page: got %d items, error %v", len(items), err)
	}
	offers := 0
	page := PhoneSearchPage{PageURL: SearchURL(model.Surugaya, saved), Items: make([]PhoneSearchItem, 0, len(items))}
	for _, item := range items {
		target, err := url.Parse(item.URL)
		if err != nil || target.Hostname() != "www.suruga-ya.jp" || item.URL != resolveURL(surugayaURL, item.ID) {
			t.Fatal("Surugaya listing lost its original URL")
		}
		if strings.HasPrefix(target.Path, "/product/other/") {
			offers++
		}
		page.Items = append(page.Items, PhoneSearchItem{Href: item.ID, Name: item.Name})
	}
	if offers != 3 {
		t.Fatalf("mixed Surugaya page: got %d shop offer links, want 3", offers)
	}
	phoneItems, err := SurugayaPhoneItems(saved, page)
	if err != nil || len(phoneItems) != 24 {
		t.Fatalf("import of mixed Surugaya page: got %d items, error %v", len(phoneItems), err)
	}
}

func TestYahooPhoneSearchFirstPage(t *testing.T) {
	saved := condition(t, model.Yahoo, `{"keyword":"テスト 版+箱","category":26146,"epoch":3}`)
	pageURL, err := url.Parse(SearchURL(model.Yahoo, saved))
	if err != nil {
		t.Fatal(err)
	}
	query := pageURL.Query()
	query.Del("b")
	query.Del("n")
	pageURL.RawQuery = query.Encode()
	base := PhoneSearchPage{PageURL: pageURL.String(), Items: []PhoneSearchItem{
		{Href: "/jp/auction/Sample123", Name: " Sample auction ", Price: "1001", BuyNow: "1500", BidCount: "3",
			Image: "https://auc-pctr.c.yimg.jp/sample.jpg"},
		{Href: "https://page.auctions.yahoo.co.jp/jp/auction/Sample123", Name: " Sample auction ", Price: "1001",
			BuyNow: "1500", BidCount: "3", Image: "https://auc-pctr.c.yimg.jp/sample.jpg"},
		{Href: "/auction/Sample456", Name: "Buy now", BuyNow: "500", Image: "https://example.test/image.jpg"},
	}}
	items, err := YahooPhoneItems(saved, base)
	if err != nil || len(items) != 2 {
		t.Fatalf("Yahoo phone items = %d, %v", len(items), err)
	}
	auction, fixedPrice := items[0], items[1]
	if auction.ID != "Sample123" || auction.URL != "https://page.auctions.yahoo.co.jp/jp/auction/Sample123" ||
		auction.Name != "Sample auction" || auction.Amount != 1001 || auction.BuyNow == nil || *auction.BuyNow != 1500 ||
		auction.BidCount == nil || *auction.BidCount != 3 || auction.Image != "https://auc-pctr.c.yimg.jp/sample.jpg" ||
		fixedPrice.ID != "Sample456" || fixedPrice.Amount != 500 || fixedPrice.Image != "" {
		t.Fatalf("unexpected Yahoo items: %+v", items)
	}
	for key, value := range map[string]string{"b": "51", "p": "other", "auccat": "26084", "s1": "other", "o1": "a", "n": "20"} {
		page := base
		changed := *pageURL
		parameters := changed.Query()
		parameters.Set(key, value)
		changed.RawQuery = parameters.Encode()
		page.PageURL = changed.String()
		if _, err := YahooPhoneItems(saved, page); err != TargetMismatch {
			t.Errorf("changed Yahoo search parameter %q: got %v, want TargetMismatch", key, err)
		}
	}
	duplicate := base
	duplicate.PageURL += "&b=1&b=1"
	if _, err := YahooPhoneItems(saved, duplicate); err != TargetMismatch {
		t.Fatalf("duplicate Yahoo page offset: got %v, want TargetMismatch", err)
	}
	login := base
	login.PageURL = "https://login.yahoo.co.jp/config/login"
	if _, err := YahooPhoneItems(saved, login); err != TargetMismatch {
		t.Fatalf("Yahoo login page: got %v, want TargetMismatch", err)
	}
}

func TestYahooPhoneRejectsInvalidListings(t *testing.T) {
	saved := condition(t, model.Yahoo, `{"keyword":"sample"}`)
	page := PhoneSearchPage{PageURL: SearchURL(model.Yahoo, saved)}
	for _, item := range []PhoneSearchItem{
		{Href: "https://paypayfleamarket.yahoo.co.jp/item/z123", Name: "Fleamarket item", Price: "100"},
		{Href: "https://example.test/jp/auction/a123", Name: "External auction", Price: "100"},
		{Href: "http://auctions.yahoo.co.jp/jp/auction/a123", Name: "Insecure auction", Price: "100"},
		{Href: "/jp/auction/a123/other", Name: "Other page", Price: "100"},
		{Href: "/jp/auction/a123", Name: "Unpriced auction"},
		{Href: "/jp/auction/a123", Name: "Out-of-range price", Price: "2147483648"},
		{Href: "/jp/auction/a123", Name: "Invalid bid count", Price: "100", BidCount: "-1"},
	} {
		page.Items = []PhoneSearchItem{item}
		if _, err := YahooPhoneItems(saved, page); err != InvalidItems {
			t.Errorf("%s: got %v, want InvalidItems", item.Name, err)
		}
	}
	page.Items = []PhoneSearchItem{}
	if items, err := YahooPhoneItems(saved, page); err != nil || len(items) != 0 {
		t.Fatalf("verified empty Yahoo page: got %d items, %v", len(items), err)
	}
}

func TestSearchHTMLFixtures(t *testing.T) {
	for _, tc := range []struct {
		name, fixture string
		site          model.Site
		id, price     string
		count         int
	}{
		{"mercari", "mercari-new.html", model.Mercari, "m37885764030", "16250", 2},
		{"yahoo-opensearch", "yahoo-new.html", model.Yahoo, "x1247466554", "", 4},
		{"yahoo-legacy", "yahoo-old.html", model.Yahoo, "x1247466554", "", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("..", "..", "test", "fixtures", "search", tc.fixture))
			if err != nil {
				t.Fatal(err)
			}
			var offsets []string
			client := fakeCollector(t, func(r *http.Request) (int, any) {
				var payload htmlRequest
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Fatal(err)
				}
				target, _ := url.Parse(payload.TargetURL)
				if tc.site == model.Yahoo {
					offsets = append(offsets, target.Query().Get("b"))
					if target.Query().Get("auccat") != "26084" {
						t.Errorf("missing Yahoo category in %s", target)
					}
				}
				if payload.Search == nil || payload.Assertion == "" || payload.Retries == 0 {
					t.Fatalf("incomplete HTML collector request: %+v", payload)
				}
				return 200, map[string]any{"success": true, "content": string(raw) + string(raw), "url": payload.TargetURL}
			})
			items, err := client.Search(t.Context(), tc.site, condition(t, tc.site, `{"keyword":"本間芽衣子","epoch":2,"category":"26084"}`))
			if err != nil || len(items) != tc.count {
				t.Fatalf("expected %d goods, got %d (%v)", tc.count, len(items), err)
			}
			if items[0].ID != tc.id || items[0].Price != tc.price {
				t.Fatalf("unexpected first listing %+v", items[0])
			}
			if tc.site == model.Yahoo && (!reflect.DeepEqual(offsets, []string{"1", "51"}) || items[0].Amount != 500) {
				t.Fatalf("Yahoo price/pagination mismatch: %+v, offsets %v", items[0], offsets)
			}
			if tc.site == model.Mercari && items[1].Status != "STATUS_SOLD_OUT" {
				t.Fatal("sold listing lost its status")
			}
		})
	}
}

func TestSearchPageEvidence(t *testing.T) {
	const target = "https://jp.mercari.com/search?keyword=a+b&sort=created_time&order=desc"
	const empty = "<main><p>該当する商品が見つかりませんでした。</p></main>"
	success := true
	for _, tc := range []struct {
		name, html, final, state string
		want                     error
	}{
		{"verified-empty", empty, target, `"empty"`, nil},
		{"hidden-empty", "<div hidden>" + empty + "</div>", target, "", UnverifiedResults},
		{"script-empty", "<script>" + empty + "</script>", target, "", UnverifiedResults},
		{"unfinished", "<main>Loading…</main>", target, "", UnverifiedResults},
		{"challenge", "<title>Just a moment...</title>", target, "", Cloudflare},
		{"stale", empty, strings.Replace(target, "a+b", "different", 1), "", TargetMismatch},
		{"duplicate-key", empty, target + "&keyword=a+b", "", TargetMismatch},
		{"contradiction", empty, target, `"items"`, InvalidResponse},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cards, err := searchCards(htmlResponse{Success: &success, Content: tc.html, URL: tc.final, ResultState: json.RawMessage(tc.state)},
				target, mercariRules)
			if err != tc.want || (err == nil && cards.Length() != 0) {
				t.Fatalf("search state = %v, want %v", err, tc.want)
			}
		})
	}

	const surugaya = "https://www.suruga-ya.jp/search?search_word=a"
	cards, err := searchCards(htmlResponse{Success: &success, URL: surugaya,
		Content: `<div id="search_header"><div class="hit">該当件数：０件</div></div>`}, surugaya, surugayaRules)
	if err != nil || cards.Length() != 0 {
		t.Fatalf("Surugaya empty state = %v", err)
	}
}

func TestFleamarketChecksEveryPageAndBuildsTrustedLinks(t *testing.T) {
	var pages []int
	stale := false
	c := fakeCollector(t, func(r *http.Request) (int, any) {
		var input struct {
			Keyword    string
			Page       int
			OnSaleOnly bool
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Keyword != "缶バッジ" ||
			!input.OnSaleOnly || r.URL.Path != "/flea/search" {
			t.Fatalf("bad flea-market request: %+v (%v)", input, err)
		}
		pages = append(pages, input.Page)
		reported := input.Page
		if stale && input.Page == 2 {
			reported = 1
		}
		item := func(id, name, status string, price int) map[string]any {
			return map[string]any{"id": id, "name": name, "status": status, "price": price,
				"itemUrl": "javascript:alert(1)", "thumbnailImageUrl": "https://example.test/image.jpg"}
		}
		items := []any{item("h/?", "缶バッジ 1", "OPEN", 500), item("sold", "sold", "SOLD", 500)}
		if input.Page == 2 {
			items = append(items, item("h2", "缶バッジ 2", "OPEN", 501), item("excluded", "まとめ売り", "OPEN", 500))
		}
		return 200, map[string]any{"success": true, "source": "yahooFleamarket", "keyword": input.Keyword,
			"page": reported, "offset": (input.Page - 1) * 100, "items": items, "totalResultsAvailable": 150}
	})
	filter := condition(t, model.YahooFleamarket, `{"keyword":" 缶バッジ ","epoch":2,"minPrice":100,"maxPrice":2000,"excludeKeywords":["まとめ売り"]}`)
	items, err := c.Search(t.Context(), model.YahooFleamarket, filter)
	if err != nil || !reflect.DeepEqual(pages, []int{1, 2}) || len(items) != 2 ||
		items[0].URL != "https://paypayfleamarket.yahoo.co.jp/item/h%2F%3F" || items[0].Image == "" {
		t.Fatalf("flea-market results = %+v, pages = %v, error = %v", items, pages, err)
	}
	stale = true
	if got, err := c.Search(t.Context(), model.YahooFleamarket, filter); err != InvalidResponse || len(got) != 0 {
		t.Fatalf("stale page produced %+v, error %v", got, err)
	}
}

func TestXianyuContractAndPriceFilters(t *testing.T) {
	badCurrency := false
	blocked := false
	c := fakeCollector(t, func(r *http.Request) (int, any) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload) != 1 ||
			payload["keyword"] != "面码" || r.URL.Path != "/xianyu/search" {
			t.Fatalf("bad Xianyu request: %+v", payload)
		}
		if blocked {
			return 403, map[string]any{"code": "CHALLENGE_REQUIRED"}
		}
		item := func(id, title string, fen int) map[string]any {
			return map[string]any{"id": id, "name": title, "priceFen": fen, "publishedAt": nil,
				"thumbnailImageUrl": "https://img.alicdn.com/fixture.jpg", "itemUrl": "https://other.test/override"}
		}
		currency := "CNY"
		if badCurrency {
			currency = "JPY"
		}
		return 200, map[string]any{"success": true, "source": "xianyu", "keyword": "面码", "page": 1, "pageSize": 30,
			"sort": "newest", "currency": currency, "resultState": "items", "hasMore": false,
			"items": []any{item("123", "面码 手办", 1499), item("456", "面码 手办", 1500),
				item("789", "面码 手办 求购", 1400), item("987", "面码 徽章", 1400)}}
	})
	filter := condition(t, model.Xianyu, `{"keyword":"面码","maxPrice":14.99,"includeKeywords":[" 手办 "],"excludeKeywords":["求购"]}`)
	items, err := c.Search(t.Context(), model.Xianyu, filter)
	if err != nil || len(items) != 1 || items[0].Amount != 1499 || items[0].URL != "https://www.goofish.com/item?id=123" {
		t.Fatalf("Xianyu results = %+v, %v", items, err)
	}
	badCurrency = true
	if _, err := c.Search(t.Context(), model.Xianyu, filter); err != InvalidResponse {
		t.Fatalf("invalid currency returned %v", err)
	}
	blocked = true
	if _, err := c.Search(t.Context(), model.Xianyu, filter); FailureOf(err) != "CHALLENGE_REQUIRED" {
		t.Fatalf("collector challenge returned %v", err)
	}
}

func TestCollectorFixtureServer(t *testing.T) {
	base := os.Getenv("GOODS_HUNTER_TEST_PAGE_URL")
	if base == "" {
		t.Skip("set GOODS_HUNTER_TEST_PAGE_URL to run companion collector fixtures")
	}
	c := New(config.Collector{Backend: config.CollectorSelfHosted, PageURL: base, YahooFleamarketURL: os.Getenv("GOODS_HUNTER_TEST_FLEA_URL"),
		XianyuURL: os.Getenv("GOODS_HUNTER_TEST_XIANYU_URL")}, config.Yahoo{})
	for _, tc := range []struct {
		site    model.Site
		keyword string
		outcome Failure
	}{
		{model.Mercari, "mock-items", "VALID"},
		{model.Mercari, "mock-parse-error", InvalidItems},
		{model.Yahoo, "mock-items", "VALID"},
		{model.Surugaya, "mock-items", "VALID"},
		{model.Surugaya, "mock-shell", UnverifiedResults},
		{model.Mandarake, "mock-sold", "VALID"},
		{model.YahooFleamarket, "mock-items", "VALID"},
		{model.Xianyu, "mock-items", "VALID"},
		{model.Xianyu, "mock-challenge", "CHALLENGE_REQUIRED"},
	} {
		t.Run(string(tc.site)+"/"+tc.keyword, func(t *testing.T) {
			schema, _ := json.Marshal(map[string]string{"keyword": tc.keyword})
			_, err := c.Search(t.Context(), tc.site, condition(t, tc.site, string(schema)))
			if FailureOf(err) != tc.outcome {
				t.Fatalf("outcome = %v, want %v", err, tc.outcome)
			}
		})
	}
}
