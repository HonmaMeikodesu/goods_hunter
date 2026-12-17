package market

import (
	"net/url"
	"strings"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func TestSameYahooPhoneSearchCanonicalRoute(t *testing.T) {
	saved := condition(t, model.Yahoo, `{"keyword":"架空品"}`)
	target := SearchURL(model.Yahoo, saved)
	expected, err := url.Parse(target)
	if err != nil {
		t.Fatal(err)
	}
	path := yahooURL + "/search/search/" + url.PathEscape(saved.Keyword) + "/0"
	for _, tt := range []struct {
		name   string
		path   string
		change map[string]string
		remove []string
		suffix string
		match  bool
	}{
		{name: "equivalent", match: true},
		{name: "explicit keyword and all categories", change: map[string]string{"p": saved.Keyword, "auccat": "0"}, match: true},
		{name: "first page defaults", remove: []string{"b", "n"}, match: true},
		{name: "trailing slash", path: path + "/", match: true},
		{name: "explicit HTTPS port", path: strings.Replace(path, "auctions.yahoo.co.jp", "auctions.yahoo.co.jp:443", 1), match: true},
		// Both WebView routes showed the new-arrivals label, but did not carry the sort in the URL.
		{name: "phone results before selecting new arrivals", remove: []string{"s1", "o1"}},
		{name: "phone results after selecting new arrivals", remove: []string{"s1", "o1", "va"}},
		{name: "phone redirect drops sort and filters", remove: []string{"s1", "o1", "exflg", "rc_ng"}},
		// These fields establish address equality for the direct route. The rendered list is separate evidence.
		{name: "phone direct route retains saved query", change: map[string]string{"p": saved.Keyword}, match: true},
		{name: "sort direction omitted", remove: []string{"o1"}},
		{name: "sort field omitted", remove: []string{"s1"}},
		{name: "different sort", change: map[string]string{"s1": "featured"}},
		{name: "different sort direction", change: map[string]string{"o1": "a"}},
		{name: "different path keyword", path: yahooURL + "/search/search/different/0"},
		{name: "different path category", path: strings.TrimSuffix(path, "/0") + "/25888"},
		{name: "invalid category encoding", path: strings.TrimSuffix(path, "/0") + "/%30"},
		{name: "extra path segment", path: path + "/extra"},
		{name: "noncanonical route", path: strings.Replace(path, "/search/search/", "/search/closedsearch/", 1)},
		{name: "other origin", path: strings.Replace(path, "auctions.yahoo.co.jp", "example.test", 1)},
		{name: "other port", path: strings.Replace(path, "auctions.yahoo.co.jp", "auctions.yahoo.co.jp:444", 1)},
		{name: "other scheme", path: strings.Replace(path, "https://", "http://", 1)},
		{name: "credentials", path: strings.Replace(path, "https://", "https://test@", 1)},
		{name: "conflicting keyword parameter", change: map[string]string{"p": "different"}},
		{name: "conflicting query category", change: map[string]string{"auccat": "25888"}},
		{name: "conflicting alternate keyword", change: map[string]string{"va": "different"}},
		{name: "alternate keyword omitted", remove: []string{"va"}},
		{name: "other page", change: map[string]string{"b": "51"}},
		{name: "other page size", change: map[string]string{"n": "100"}},
		{name: "filter omitted", remove: []string{"exflg"}},
		{name: "filter changed", change: map[string]string{"rc_ng": "0"}},
		{name: "additional filter", change: map[string]string{"price_from": "50"}},
		{name: "duplicate filter", suffix: "&%76a=" + url.QueryEscape(saved.Keyword)},
		{name: "malformed query", suffix: "&extra=%GG"},
		{name: "invalid query separator", suffix: ";extra=1"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			query := expected.Query()
			query.Del("p")
			for key, value := range tt.change {
				query.Set(key, value)
			}
			for _, key := range tt.remove {
				query.Del(key)
			}
			candidatePath := path
			if tt.path != "" {
				candidatePath = tt.path
			}
			if got := sameYahooPhoneSearch(target, candidatePath+"?"+query.Encode()+tt.suffix); got != tt.match {
				t.Errorf("match = %v, want %v", got, tt.match)
			}
		})
	}
}

func TestSameYahooPhoneSearchCanonicalClassifiedRoute(t *testing.T) {
	saved := condition(t, model.Yahoo, `{"keyword":"sample+ / box","category":"25888"}`)
	target := SearchURL(model.Yahoo, saved)
	expected, err := url.Parse(target)
	if err != nil {
		t.Fatal(err)
	}
	query := expected.Query()
	query.Del("p")
	query.Del("auccat")
	path := yahooURL + "/search/search/" + url.PathEscape(saved.Keyword) + "/"
	if !sameYahooPhoneSearch(target, path+"25888?"+query.Encode()) {
		t.Fatal("the correct category and escaped keyword must match")
	}
	if sameYahooPhoneSearch(target, path+"0?"+query.Encode()) {
		t.Fatal("all categories must not match a classified task")
	}
}

func TestYahooPhoneItemsCanonicalRoute(t *testing.T) {
	saved := condition(t, model.Yahoo, `{"keyword":"架空品"}`)
	expected, err := url.Parse(SearchURL(model.Yahoo, saved))
	if err != nil {
		t.Fatal(err)
	}
	query := expected.Query()
	query.Del("p")
	path := yahooURL + "/search/search/" + url.PathEscape(saved.Keyword) + "/0?"
	page := PhoneSearchPage{
		PageURL: path + query.Encode(),
		Items:   []PhoneSearchItem{{Href: "/jp/auction/Sample123", Name: "Fixture item", Price: "1001"}},
	}
	items, err := YahooPhoneItems(saved, page)
	if err != nil || len(items) != 1 || items[0].ID != "Sample123" || items[0].Amount != 1001 {
		t.Fatalf("got %+v, %v, want one valid Yahoo item", items, err)
	}
	query.Del("s1")
	query.Del("o1")
	page.PageURL = path + query.Encode()
	items, err = YahooPhoneItems(saved, page)
	if err != TargetMismatch || len(items) != 0 {
		t.Fatalf("page without sort gave %+v, %v, want TargetMismatch", items, err)
	}
}

func TestYahooRenderedSearchCanonicalRedirect(t *testing.T) {
	target := SearchURL(model.Yahoo, condition(t, model.Yahoo, `{"keyword":"test"}`))
	u, _ := url.Parse(target)
	q := u.Query()
	q.Del("p")
	q.Del("b")
	u.Path += "/test/0"
	ok := true
	page := htmlResponse{Success: &ok, Content: `<div class="Result__body"><ul class="Products__items"><li class="Product">sample</li></ul></div>`}
	u.RawQuery = q.Encode()
	page.URL = u.String()
	if cards, err := searchCards(page, target, yahooRules); err != nil || cards.Length() != 1 {
		t.Fatalf("equivalent redirect: %v", err)
	}
	q.Del("s1")
	u.RawQuery = q.Encode()
	page.URL = u.String()
	if _, err := searchCards(page, target, yahooRules); err != TargetMismatch {
		t.Fatalf("missing sort: %v", err)
	}
}
