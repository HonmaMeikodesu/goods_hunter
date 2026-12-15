package store

import (
	"strings"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func TestDiscoveryPreview(t *testing.T) {
	item := model.Item{Name: "  本間芽衣子\n\t 缶バッジ　", Price: "¥1000"}
	want := DiscoveryPreview{Site: model.Surugaya, Name: "本間芽衣子 缶バッジ"}
	if got := discoveryPreview(model.Surugaya, item); got != want {
		t.Fatalf("new product preview = %+v, want %+v", got, want)
	}
	item.Name = strings.Repeat("花🌸", 100) + "限定"
	item.ListingUpdate = true
	item.PriceChange = true
	item.Price = "¥1000 →\n¥800"
	got := discoveryPreview(model.Surugaya, item)
	if got.Name != strings.Repeat("花🌸", 100)+"…" || !got.PriceChange || got.Price != "¥1000 → ¥800" {
		t.Fatalf("price change preview = %+v", got)
	}
	if got := discoveryPreview(model.Xianyu, model.Item{Name: "　\t"}); got.Name != "未命名商品" {
		t.Fatalf("blank title preview = %+v", got)
	}
}
