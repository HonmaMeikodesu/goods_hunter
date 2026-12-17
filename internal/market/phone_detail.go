package market

import (
	"net/url"
	"strings"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

// PhoneDetail contains only public product fields. A missing price by itself
// is never evidence that an item has sold.
type PhoneDetail struct {
	Name   string `json:"name"`
	Price  string `json:"price"`
	Image  string `json:"image"`
	Sold   bool   `json:"sold"`
	CanBuy bool   `json:"canBuy"`
}

func PhoneSnapshot(c model.Condition, page string, detail *PhoneDetail) (model.Snapshot, error) {
	link, err := ParseDetailLink(page)
	if err != nil || link.DetailSite != c.DetailSite || link.GoodID != c.GoodID {
		return model.Snapshot{}, TargetMismatch
	}
	if detail == nil || strings.TrimSpace(detail.Name) == "" || len(detail.Name) > 2048 || len(detail.Price) > 128 || detail.Sold && detail.CanBuy {
		return model.Snapshot{}, InvalidItems
	}
	price := trackingYen(detail.Price)
	if price == "" && !detail.Sold && !(c.DetailSite == "surugaya" && detail.CanBuy) {
		return model.Snapshot{}, InvalidItems
	}
	status := model.ListingOnSale
	if detail.Sold {
		status = model.ListingSoldOut
		if c.DetailSite == "surugaya" {
			price = ""
		}
	}
	image := ""
	if u, e := url.Parse(detail.Image); e == nil && u.Scheme == "https" && u.User == nil && u.Hostname() != "" && len(detail.Image) <= 2048 {
		image = detail.Image
	}
	return model.Snapshot{ID: c.GoodID, Name: strings.TrimSpace(detail.Name), Price: price, Status: status, Thumbnails: []string{image}}, nil
}
