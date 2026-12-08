package market

import (
	"net/url"
	"strings"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

// ParseDetailLink accepts product pages on the supported sites. The collector
// always builds its own destination with DetailURL.
func ParseDetailLink(raw string) (model.Condition, error) {
	raw = strings.TrimSpace(raw)
	target, err := url.Parse(raw)
	if len(raw) > 2048 || err != nil || target.Scheme != "https" || target.User != nil ||
		port(target) != "443" || target.EscapedPath() != target.Path {
		return model.Condition{}, InvalidRequest
	}

	var site, id string
	path := strings.TrimSuffix(target.Path, "/")
	switch strings.ToLower(target.Hostname()) {
	case "jp.mercari.com":
		site = "mercari"
		if strings.HasPrefix(path, "/en/") {
			path = strings.TrimPrefix(path, "/en")
		}
		id, _ = strings.CutPrefix(path, "/item/")
	case "auctions.yahoo.co.jp", "page.auctions.yahoo.co.jp":
		site = "yahoo"
		if match := yahooID.FindStringSubmatch(path); match != nil {
			id = match[1]
		}
	case "www.suruga-ya.jp", "suruga-ya.jp":
		site = "surugaya"
		id, _ = strings.CutPrefix(path, "/product/detail/")
	case "order.mandarake.co.jp":
		site = "mandarake"
		if codes := target.Query()["itemCode"]; path == "/order/detailPage/item" && len(codes) == 1 {
			id = codes[0]
		}
	}
	return model.NewDetailCondition(site, id, false)
}

func DetailMarket(site string) model.Site {
	switch site {
	case "mercari":
		return model.Mercari
	case "yahoo":
		return model.Yahoo
	case "surugaya":
		return model.Surugaya
	case "mandarake":
		return model.Mandarake
	default:
		return ""
	}
}
