package notify

import (
	"bytes"
	_ "embed"
	"html/template"
	"net/url"

	"github.com/HonmaMeikodesu/goods_hunter/internal/market"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

//go:embed products.html
var productsHTML string

var productsTemplate = template.Must(template.New("products").Parse(productsHTML))

type card struct {
	Name     string
	URL      string
	Image    string
	Price    string
	Sold     bool
	StopURL  string
	OldPrice string
}

func SnapshotMessage(w model.Watcher, detailSite string, current, next model.Snapshot, publicURL string) (Message, error) {
	query := url.Values{"type": {string(model.Surveillance)}, "id": {w.ID}}
	product := card{Name: next.Name, URL: market.DetailURL(detailSite, next.ID),
		Sold: next.Status == "sold_out", Price: next.Price, OldPrice: current.Price,
		StopURL: publicURL + "/goods/unregisterGoodsWatcher?" + query.Encode()}
	if len(next.Thumbnails) > 0 {
		product.Image = next.Thumbnails[0]
	}
	return renderProducts(w.Owner, detailSite+" item: "+next.Name, []card{product})
}

func renderProducts(recipient, subject string, cards []card) (Message, error) {
	var html bytes.Buffer
	if err := productsTemplate.Execute(&html, cards); err != nil {
		return Message{}, err
	}
	return Message{To: recipient, Subject: subject, HTML: html.String()}, nil
}
