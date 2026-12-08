package market

import (
	"slices"

	"github.com/PuerkitoBio/goquery"
)

func surugayaWaitingForStock(doc *goquery.Document) bool {
	for _, control := range doc.Find(`button, input, [role="button"]`).EachIter() {
		if control.Closest(`[hidden], [aria-hidden="true"]`).Length() == 0 &&
			surugayaControlHasLabel(control, "入荷待ちリストへ", "入荷待ちリストに追加") {
			return true
		}
	}
	return false
}

func surugayaCanAddToCart(doc *goquery.Document) bool {
	for _, control := range doc.Find("#price_group, .price_group").Find(`button, input, a, [role="button"]`).EachIter() {
		if control.Closest(`[disabled], [hidden], [aria-disabled="true"], [aria-hidden="true"]`).Length() == 0 &&
			surugayaControlHasLabel(control, "カートに入れる") {
			return true
		}
	}
	return false
}

func surugayaControlHasLabel(control *goquery.Selection, labels ...string) bool {
	for _, label := range []string{
		control.AttrOr("value", ""),
		control.AttrOr("aria-label", ""),
		control.AttrOr("alt", ""),
		control.Find("img[alt]").First().AttrOr("alt", ""),
		control.Text(),
	} {
		if slices.Contains(labels, normalizeNotice(label)) {
			return true
		}
	}
	return false
}

func yahooAuctionEnded(doc *goquery.Document) bool {
	for _, notice := range doc.Find(`h1, h2, [role="status"], [role="alert"]`).EachIter() {
		switch normalizeNotice(notice.Text()) {
		case "このオークションは終了しています", "このオークションは終了しました", "オークションは終了しました":
			return true
		}
	}
	return false
}
