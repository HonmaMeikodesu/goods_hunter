package market

import (
	"context"
	"net/url"
	"strings"
	"time"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

func DetailURL(site, id string) string {
	switch site {
	case "mercari":
		return mercariURL + "/item/" + url.PathEscape(id)
	case "yahoo":
		return yahooURL + "/jp/auction/" + url.PathEscape(id)
	case "surugaya":
		return surugayaURL + "/product/detail/" + url.PathEscape(id)
	case "mandarake":
		return mandarakeURL + "/order/detailPage/item?itemCode=" + url.QueryEscape(id)
	default:
		return ""
	}
}

func (c *Client) Snapshot(ctx context.Context, condition model.Condition) (model.Snapshot, error) {
	site, id := condition.DetailSite, condition.GoodID
	request := htmlRequest{TargetURL: DetailURL(site, id), Retries: 3}
	var priceSelector, soldSelector string
	switch site {
	case "mercari":
		request.Evaluate, request.Assertion = mercariJPY, `data-testid="price"`
		priceSelector = `[data-testid="converted-currency-section"] > p:nth-child(3)`
		soldSelector = `div[role="img"][data-testid="thumbnail-sticker"][aria-label="売り切れ"]`
	case "surugaya":
		request.Cookies, request.Assertion = &surugayaCookies, "price_group"
		priceSelector, soldSelector = ".text-price-detail.price-buy", `[value="入荷待ちリストへ"]`
	case "yahoo":
		cookies, err := c.yahooCookies(time.Now())
		if err != nil {
			return model.Snapshot{}, err
		}
		if len(cookies) > 0 {
			request.Cookies = &cookies
		}
		request.Assertion = "itemStatus"
		priceSelector = "div > div > div > dl > dd > span"
	case "mandarake":
		request.Cookies, request.Assertion = &mandarakeCookies, "在庫"
		priceSelector, soldSelector = ".shohin_price.__price+p", ".operate .soldout"
	default:
		return model.Snapshot{}, InvalidRequest
	}
	if condition.TrackPrice {
		// An unavailable listing can have no price block at all.
		request.Assertion = "og:title"
	}
	response, err := c.render(ctx, request)
	if err != nil {
		return model.Snapshot{}, err
	}
	if site == "yahoo" && yahooLoginRedirect(response.URL) {
		return model.Snapshot{}, LoginRequired
	}
	doc, err := readHTML(response)
	if err != nil {
		return model.Snapshot{}, err
	}
	if condition.TrackPrice {
		resolved, err := ParseDetailLink(response.URL)
		if err != nil || resolved.DetailSite != site || resolved.GoodID != id {
			return model.Snapshot{}, TargetMismatch
		}
	}
	price := doc.Find(priceSelector).First().Text()
	sold := soldSelector != "" && doc.Find(soldSelector).Length() > 0
	var canBuy bool
	if condition.TrackPrice {
		switch site {
		case "yahoo":
			price = yahooCurrentPrice(doc)
			sold = yahooAuctionEnded(doc)
		case "surugaya":
			sold = surugayaWaitingForStock(doc)
			price = trackingYen(price)
			if sold {
				price = ""
			} else if price == "" {
				canBuy = surugayaCanAddToCart(doc)
			}
		default:
			price = trackingYen(price)
			if site == "mercari" && price == "" {
				price = trackingYen(doc.Find(`[data-testid="price"]`).First().Text())
			}
		}
	}
	title := doc.Find(`meta[property="og:title"]`).First().AttrOr("content", "")
	if strings.TrimSpace(title) == "" || (strings.TrimSpace(price) == "" && !sold && !canBuy) {
		return model.Snapshot{}, InvalidItems
	}
	status := model.ListingOnSale
	if sold {
		status = model.ListingSoldOut
	}
	image := doc.Find(`meta[property="og:image"]`).First().AttrOr("content", "")
	return model.Snapshot{ID: id, Name: title, Price: price, Status: status,
		Thumbnails: []string{resolveURL(request.TargetURL, image)}}, nil
}
