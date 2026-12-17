package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCollectorBackendSwitch(t *testing.T) {
	dir := t.TempDir()
	configFile := filepath.Join(dir, "alicloud.json")
	if err := os.WriteFile(configFile, []byte(`{
		"accessKeyId": "fixture-id",
		"accessKeySecret": "fixture-value",
		"url": "https://page.example",
		"yahooFleamarketUrl": "https://flea.example",
		"xianyuUrl": "https://xianyu.example"
	}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GOODS_HUNTER_COLLECTOR_BACKEND", "")
	t.Setenv("GOODS_HUNTER_COLLECTOR_PAGE_URL", "http://127.0.0.1:29000/")
	t.Setenv("GOODS_HUNTER_COLLECTOR_YAHOO_FLEAMARKET_URL", "")
	t.Setenv("GOODS_HUNTER_COLLECTOR_XIANYU_URL", "")
	t.Setenv("YAHOO_FLEAMARKET_FC_URL", "https://flea-override.example")
	t.Setenv("XIANYU_FC_URL", "")

	wantFC := Collector{
		Backend: CollectorFC, AccessKeyID: "fixture-id", AccessKeySecret: "fixture-value",
		PageURL: "https://page.example", YahooFleamarketURL: "https://flea-override.example", XianyuURL: "https://xianyu.example",
	}
	if got, err := loadCollector(dir); err != nil || got != wantFC {
		t.Fatalf("default FC configuration or legacy override was lost: %v", err)
	}
	t.Setenv("GOODS_HUNTER_COLLECTOR_BACKEND", "self-hosted")
	wantSelfHosted := Collector{
		Backend: CollectorSelfHosted, PageURL: "http://127.0.0.1:29000/",
		YahooFleamarketURL: "http://127.0.0.1:19001/search", XianyuURL: "http://127.0.0.1:19002/search",
	}
	if got, err := loadCollector(dir); err != nil || got != wantSelfHosted {
		t.Fatalf("self-hosted mode did not isolate its endpoints and credentials: %v", err)
	}
	t.Setenv("GOODS_HUNTER_COLLECTOR_BACKEND", "fc")
	if got, err := loadCollector(dir); err != nil || got != wantFC {
		t.Fatalf("switching back lost the existing FC configuration: %v", err)
	}
	if err := os.WriteFile(configFile, []byte("malformed FC settings"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GOODS_HUNTER_COLLECTOR_BACKEND", "self-hosted")
	if got, err := loadCollector(dir); err != nil || got != wantSelfHosted {
		t.Fatalf("self-hosted mode depends on an FC configuration file: %v", err)
	}
	t.Setenv("GOODS_HUNTER_COLLECTOR_BACKEND", "unknown")
	if _, err := loadCollector(dir); err == nil {
		t.Fatal("invalid backend was accepted")
	}
}
