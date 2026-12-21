package market

import (
	"errors"
	"net/url"
	"strings"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func TestXianyuPhoneSearchPreservesLongTitles(t *testing.T) {
	saved := condition(t, model.Xianyu, `{"keyword":"sample","minPrice":12,"includeKeywords":["fixture"],"excludeKeywords":["broken"]}`)
	longTitle := strings.Repeat("界", 284) + "fixture"
	longItem := PhoneSearchItem{Href: "/item?id=123", Name: longTitle, Price: "1250"}
	page := PhoneSearchPage{PageURL: SearchURL(model.Xianyu, saved), Items: []PhoneSearchItem{
		{Href: "/item?id=234", Name: "fixture", Price: "1250"},
		longItem,
		{Href: "/item?id=345", Name: longTitle + " broken", Price: "1250"},
		longItem,
	}}
	items, err := PhoneSearchItems(model.Xianyu, saved, page)
	if err != nil || len(items) != 2 {
		t.Fatalf("expected both matching items after filtering and deduplication, got %d: %v", len(items), err)
	}
	if items[1].ID != "123" || items[1].Name != longTitle {
		t.Fatal("the long title must be preserved in full")
	}
}

func TestXianyuPhoneSearchDailyRateAndFilteredBatch(t *testing.T) {
	saved := condition(t, model.Xianyu, `{"keyword":"sample","maxPrice":25}`)
	page := PhoneSearchPage{PageURL: SearchURL(model.Xianyu, saved), Items: []PhoneSearchItem{
		{Href: "/item?id=123", Name: "fixture", Price: "2500", PriceUnit: "day"},
		{Href: "/item?id=234", Name: "fixture", Price: "2500", PriceUnit: "other"},
		{Href: "/item?id=345", Name: "fixture", Price: "2501"},
	}}
	items, err := PhoneSearchItems(model.Xianyu, saved, page)
	if err != nil || len(items) != 1 || items[0].ID != "123" || items[0].SearchPrice(model.Xianyu) != "人民币 ¥25.00/天" {
		t.Fatalf("daily rental: %+v, %v", items, err)
	}
	page.Items = page.Items[1:]
	if items, err := PhoneSearchItems(model.Xianyu, saved, page); err != nil || len(items) != 0 {
		t.Fatalf("valid but filtered items must count as readable: %+v, %v", items, err)
	}
}

func TestXianyuPhoneSearchRejectsInvalidFields(t *testing.T) {
	saved := condition(t, model.Xianyu, `{"keyword":"sample"}`)
	pageURL := SearchURL(model.Xianyu, saved)
	const validLink = "/item?id=123"
	for _, tc := range []struct {
		field, href, name, price, reason string
	}{
		{"link", "https://example.invalid/item?id=123", "fixture", "1250", "的详情链接无效"},
		{"id", "/item?id=123&id=234", "fixture", "1250", "的详情链接缺少有效且唯一的商品编号"},
		{"empty name", validLink, " ", "1250", "的标题为空"},
		{"oversized UTF-8 name", validLink, strings.Repeat("界", 21845) + "x", "1250", "的 UTF-8 标题超过 65535 字节的存储上限"},
		{"price", validLink, "fixture", "-1", "的价格无效"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			bad := PhoneSearchItem{Href: tc.href, Name: tc.name, Price: tc.price}
			page := PhoneSearchPage{PageURL: pageURL, Items: []PhoneSearchItem{bad, bad}}
			items, err := PhoneSearchItems(model.Xianyu, saved, page)
			if len(items) != 0 || !errors.Is(err, InvalidItems) || err.Error() != "闲鱼上传的第 1 件商品"+tc.reason+"。" {
				t.Fatalf("expected a sanitized rejection for an unreadable page, got %d items: %v", len(items), err)
			}
			page.Items[1] = PhoneSearchItem{Href: "/item?id=234", Name: "fixture", Price: "1250"}
			items, err = PhoneSearchItems(model.Xianyu, saved, page)
			if err != nil || len(items) != 1 || items[0].ID != "234" {
				t.Fatalf("expected only the readable item: %+v, %v", items, err)
			}
		})
	}
	for _, tc := range []struct {
		url, reason string
	}{
		{"https://example.invalid/search?q=sample", "闲鱼搜索页地址无效或与已保存任务的搜索地址不符。"},
		{xianyuURL + "/search?q=other", "闲鱼搜索页的关键词参数重复或与已保存任务不符。"},
		{pageURL + "&page=2", "闲鱼搜索页的页码参数重复或与任务要求的第一页不符。"},
	} {
		_, err := PhoneSearchItems(model.Xianyu, saved, PhoneSearchPage{PageURL: tc.url, Items: []PhoneSearchItem{}})
		if !errors.Is(err, TargetMismatch) || err.Error() != tc.reason {
			t.Fatalf("expected a sanitized search-page rejection, got %v", err)
		}
	}
}

func TestPhoneSearchAdditionalMarketplaces(t *testing.T) {
	cases := []struct {
		site                     model.Site
		schema, id, link, price  string
		amount                   int64
		row                      PhoneSearchItem
		changedQuery, wrongValue string
	}{
		{
			site: model.Mercari, schema: `{"keyword":"sample"}`, id: "m123",
			link: "https://jp.mercari.com/item/m123", price: "1600",
			row: PhoneSearchItem{Href: "/item/m123?ref=fixture", Name: "Fixture card", Price: "1600",
				Status: "STATUS_SOLD_OUT", Image: "https://static.mercdn.net/photos/sample.jpg"},
			changedQuery: "page_token", wrongValue: "v1:11",
		},
		{
			site: model.Mandarake, schema: `{"keyword":"sample","page":2}`, id: "12345",
			link: "https://order.mandarake.co.jp/order/detailPage/item?itemCode=12345&deviceId=1", price: "1,600円",
			row: PhoneSearchItem{Href: "/order/detailPage/item?itemCode=12345", Name: "Fixture card", Price: "1,600円",
				Image: "https://img.mandarake.co.jp/photos/sample.jpg"},
			changedQuery: "page", wrongValue: "1",
		},
		{
			site: model.YahooFleamarket, schema: `{"keyword":"sample / box","minPrice":1500}`, id: "z123",
			link: "https://paypayfleamarket.yahoo.co.jp/item/z123", amount: 1600,
			row: PhoneSearchItem{Href: "/item/z123", Name: "Fixture card", Price: "1600", Status: "OPEN",
				Image: "https://auc-pctr.c.yimg.jp/photos/sample.jpg"},
			changedQuery: "open", wrongValue: "0",
		},
		{
			site: model.Xianyu, schema: `{"keyword":"sample","minPrice":12.34,"maxPrice":13,"includeKeywords":["fixture"]}`, id: "12345",
			link: "https://www.goofish.com/item?id=12345", amount: 1234,
			row: PhoneSearchItem{Href: "/item?categoryId=123&id=12345", Name: "Fixture card", Price: "1234",
				Image: "https://img.alicdn.com/photos/sample.jpg"},
			changedQuery: "page", wrongValue: "2",
		},
	}
	for _, tc := range cases {
		t.Run(string(tc.site), func(t *testing.T) {
			saved := condition(t, tc.site, tc.schema)
			page := PhoneSearchPage{PageURL: SearchURL(tc.site, saved), Items: []PhoneSearchItem{tc.row, tc.row}}
			items, err := PhoneSearchItems(tc.site, saved, page)
			if err != nil || len(items) != 1 {
				t.Fatalf("got %d items: %v", len(items), err)
			}
			item := items[0]
			if item.ID != tc.id || item.URL != tc.link || item.Name != tc.row.Name || item.Price != tc.price ||
				item.Amount != tc.amount || item.Status != tc.row.Status || item.Image != tc.row.Image {
				t.Fatalf("unexpected phone item: %+v", item)
			}
			target, err := url.Parse(page.PageURL)
			if err != nil {
				t.Fatal(err)
			}
			params := target.Query()
			params.Set(tc.changedQuery, tc.wrongValue)
			target.RawQuery = params.Encode()
			if _, err := PhoneSearchItems(tc.site, saved, PhoneSearchPage{PageURL: target.String(), Items: page.Items}); !errors.Is(err, TargetMismatch) {
				t.Fatalf("changed search condition: %v", err)
			}
			page.Items = page.Items[:1]
			page.Items[0].Href = "https://example.test" + tc.row.Href
			if _, err := PhoneSearchItems(tc.site, saved, page); !errors.Is(err, InvalidItems) {
				t.Fatalf("off-site product URL: %v", err)
			}
		})
	}
}

func TestPhoneSearchPreservesFilteredWatchConditions(t *testing.T) {
	for _, tc := range []struct {
		site   model.Site
		schema string
		rows   []PhoneSearchItem
	}{
		{model.YahooFleamarket, `{"keyword":"sample","minPrice":1000,"excludeKeywords":["broken"]}`, []PhoneSearchItem{
			{Href: "/item/z123", Name: "Fixture", Price: "1200", Status: "OPEN"},
			{Href: "/item/z456", Name: "Broken fixture", Price: "1200", Status: "OPEN"},
			{Href: "/item/z789", Name: "Fixture", Price: "999", Status: "OPEN"},
		}},
		{model.Xianyu, `{"keyword":"sample","minPrice":12.34,"maxPrice":15,"includeKeywords":["fixture"],"excludeKeywords":["broken"]}`, []PhoneSearchItem{
			{Href: "/item?id=123", Name: "Fixture", Price: "1234"},
			{Href: "/item?id=456", Name: "Broken fixture", Price: "1234"},
			{Href: "/item?id=789", Name: "Fixture", Price: "1233"},
			{Href: "/item?id=480", Name: "Different title", Price: "1234"},
		}},
	} {
		t.Run(string(tc.site), func(t *testing.T) {
			saved := condition(t, tc.site, tc.schema)
			page := PhoneSearchPage{PageURL: SearchURL(tc.site, saved), Items: tc.rows}
			items, err := PhoneSearchItems(tc.site, saved, page)
			if err != nil || len(items) != 1 || items[0].Name != tc.rows[0].Name {
				t.Fatalf("task filters kept %d items: %v", len(items), err)
			}
			if tc.site == model.YahooFleamarket {
				page.Items[0].Status = "SOLD"
				if _, err := PhoneSearchItems(tc.site, saved, page); err != InvalidItems {
					t.Fatalf("sold Fleamarket item: %v", err)
				}
			}
		})
	}
}
