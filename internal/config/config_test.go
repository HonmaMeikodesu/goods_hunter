package config

import "testing"

func TestCollectorEndpoints(t *testing.T) {
	t.Setenv("GOODS_HUNTER_COLLECTOR_PAGE_URL", "http://127.0.0.1:29000/")
	t.Setenv("GOODS_HUNTER_COLLECTOR_YAHOO_FLEAMARKET_URL", "")
	t.Setenv("GOODS_HUNTER_COLLECTOR_XIANYU_URL", "")
	wantSelfHosted := Collector{
		PageURL:            "http://127.0.0.1:29000/",
		YahooFleamarketURL: "http://127.0.0.1:19001/search", XianyuURL: "http://127.0.0.1:19002/search",
	}
	if got := SelfHostedCollector(); got != wantSelfHosted {
		t.Fatalf("unexpected endpoints: %+v", got)
	}
}
