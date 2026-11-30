package market

import (
	"net/url"
	"testing"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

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
			if _, err := PhoneSearchItems(tc.site, saved, PhoneSearchPage{PageURL: target.String(), Items: page.Items}); err != TargetMismatch {
				t.Fatalf("changed search condition: %v", err)
			}
			page.Items[0].Href = "https://example.test" + tc.row.Href
			if _, err := PhoneSearchItems(tc.site, saved, page); err != InvalidItems {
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
