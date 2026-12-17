package market

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/PuerkitoBio/goquery"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func TestYahooTrackingReadsCurrentPrice(t *testing.T) {
	for _, tt := range []struct {
		html string
		want string
	}{
		{`<dl><dt>即決</dt><dd>9,000円</dd><dt>送料</dt><dd>300円</dd>
		  <dt><span>現在の価格</span></dt><dd><span>２，１００</span>円 (税込)</dd></dl>`, "¥2100"},
		{`<dl><dt>現在</dt><dd><span>1,500円</span><span>（税 150 円）</span></dd></dl>`, "¥1500"},
		{`<dl><dt>即決価格</dt><dd><span>8,000円</span></dd><dt>送料</dt><dd>400円</dd></dl>`, ""},
	} {
		doc, err := goquery.NewDocumentFromReader(strings.NewReader(tt.html))
		if err != nil {
			t.Fatal(err)
		}
		if got := yahooCurrentPrice(doc); got != tt.want {
			t.Errorf("current auction price = %q, want %q (%s)", got, tt.want, tt.html)
		}
	}
}

func TestParseDetailLinkCanonicalizesSupportedListings(t *testing.T) {
	for _, tt := range []struct {
		link string
		site string
		id   string
	}{
		{"https://page.auctions.yahoo.co.jp/jp/auction/a123456?ref=app", "yahoo", "a123456"},
		{"https://auctions.yahoo.co.jp/auction/a123456/", "yahoo", "a123456"},
		{"https://jp.mercari.com/item/m123456#image", "mercari", "m123456"},
		{"https://jp.mercari.com/en/item/m123456", "mercari", "m123456"},
		{"https://www.suruga-ya.jp/product/detail/123456", "surugaya", "123456"},
		{"https://order.mandarake.co.jp/order/detailPage/item?itemCode=123456&deviceId=1", "mandarake", "123456"},
		{"https://auctions.yahoo.co.jp.example.invalid/jp/auction/a123456", "", ""},
		{"https://example.invalid@auctions.yahoo.co.jp/jp/auction/a123456", "", ""},
		{"https://auctions.yahoo.co.jp:444/jp/auction/a123456", "", ""},
		{"https://auctions.yahoo.co.jp/jp/auction/a123456/related", "", ""},
	} {
		got, err := ParseDetailLink(tt.link)
		if (err != nil) != (tt.site == "") || got.DetailSite != tt.site || got.GoodID != tt.id {
			t.Errorf("ParseDetailLink(%q) = %s/%s, %v; want %s/%s", tt.link, got.DetailSite, got.GoodID, err, tt.site, tt.id)
		}
	}
}

func TestTrackedAuctionSnapshotChecksListingIdentity(t *testing.T) {
	target := condition(t, model.Surveillance, `{"type":"yahoo","goodId":"a123456","trackPrice":true}`)
	const html = `<meta property="og:title" content="Auction fixture">
		<dl><dt>即決</dt><dd>8,000円</dd><dt>現在:</dt><dd><span>3,500</span>円</dd></dl>`
	for _, id := range []string{"a123456", "a543210"} {
		client := fakeCollector(t, func(r *http.Request) (int, any) {
			var request htmlRequest
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
				request.TargetURL != DetailURL("yahoo", "a123456") {
				t.Fatalf("unexpected auction request: %+v (%v)", request, err)
			}
			return http.StatusOK, map[string]any{
				"success": true, "content": html, "url": "https://page.auctions.yahoo.co.jp/jp/auction/" + id,
			}
		})
		snapshot, err := client.Snapshot(t.Context(), target)
		if id == target.GoodID {
			if err != nil || snapshot.Price != "¥3500" || snapshot.ID != id {
				t.Fatalf("wrong auction snapshot: %+v (%v)", snapshot, err)
			}
		} else if !errors.Is(err, TargetMismatch) {
			t.Fatalf("accepted a different auction: %+v (%v)", snapshot, err)
		}
	}
}

func TestTrackedStockCanBeReadWithoutPriceMarkup(t *testing.T) {
	for _, tc := range []struct {
		name, site, id, body, status, price string
	}{
		{"stock wait input", "surugaya", "871143009", `<input type="submit" value="入荷待ちリストへ">`, model.ListingSoldOut, ""},
		{"stock wait button", "surugaya", "871143009", `<button>入荷待ちリストに追加</button>`, model.ListingSoldOut, ""},
		{"surugaya in stock", "surugaya", "871143009", `<span class="text-price-detail price-buy">￥2,000 税込</span>`, model.ListingOnSale, "¥2000"},
		{"buyable with no price", "surugaya", "871143009", `<div id="price_group"><button><img alt="カートに入れる"></button></div>`, model.ListingOnSale, ""},
		{"hidden wait button", "surugaya", "871143009", `<div class="price_group"><button>カートに入れる</button><input hidden value="入荷待ちリストへ"></div>`, model.ListingOnSale, ""},
		{"disabled buy button", "surugaya", "871143009", `<div class="price_group"><button disabled>カートに入れる</button></div>`, "", ""},
		{"buy button outside the offer", "surugaya", "871143009", `<aside><button>カートに入れる</button></aside>`, "", ""},
		{"auction ended", "yahoo", "a123456", `<h2>このオークションは終了しています。</h2>`, model.ListingSoldOut, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target, err := model.NewDetailCondition(tc.site, tc.id, true)
			if err != nil {
				t.Fatal(err)
			}
			link := DetailURL(tc.site, tc.id)
			client := fakeCollector(t, func(r *http.Request) (int, any) {
				var request htmlRequest
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
					request.TargetURL != link || request.Assertion != "og:title" {
					t.Fatalf("tracked detail request = %+v (%v)", request, err)
				}
				return http.StatusOK, map[string]any{
					"success": true, "content": `<meta property="og:title" content="Stock fixture">` + tc.body,
					"url": link,
				}
			})
			snapshot, err := client.Snapshot(t.Context(), target)
			if tc.status == "" {
				if !errors.Is(err, InvalidItems) {
					t.Fatalf("an unknown stock state was accepted: %+v (%v)", snapshot, err)
				}
				return
			}
			if err != nil || snapshot.Status != tc.status || snapshot.Price != tc.price {
				t.Fatalf("tracked snapshot = %+v (%v)", snapshot, err)
			}
		})
	}
}

func TestPhoneDetailIdentityAndAvailability(t *testing.T) {
	c := condition(t, model.Surveillance, `{"type":"yahoo","goodId":"a123456","trackPrice":true}`)
	input := PhoneDetail{Name: "fixture", Price: "1,300円"}
	if _, err := PhoneSnapshot(c, DetailURL("yahoo", "other"), &input); !errors.Is(err, TargetMismatch) {
		t.Fatal("accepted different item")
	}
	url := DetailURL("yahoo", "a123456")
	if snap, err := PhoneSnapshot(c, url, &input); err != nil || snap.Status != model.ListingOnSale || snap.Price != "¥1300" {
		t.Fatalf("phone quote: %+v %v", snap, err)
	}
	input.Price = ""
	if _, err := PhoneSnapshot(c, url, &input); !errors.Is(err, InvalidItems) {
		t.Fatal("missing price must not imply sold")
	}
	input.Sold = true
	if snap, err := PhoneSnapshot(c, url, &input); err != nil || snap.Status != model.ListingSoldOut {
		t.Fatalf("ended auction: %+v %v", snap, err)
	}
}
