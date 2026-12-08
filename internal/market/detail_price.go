package market

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/text/unicode/norm"
)

var detailYen = regexp.MustCompile(`^(?:[¥￥]|JPY)?\s*([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\s*円)?(?:\s*(?:税込|\(\s*税込\s*\)))?$`)

func trackingYen(value string) string {
	match := detailYen.FindStringSubmatch(strings.TrimSpace(norm.NFKC.String(value)))
	if match == nil {
		return ""
	}
	amount, err := strconv.ParseUint(strings.ReplaceAll(match[1], ",", ""), 10, 53)
	if err != nil {
		return ""
	}
	return "¥" + strconv.FormatUint(amount, 10)
}

func yahooCurrentPrice(doc *goquery.Document) string {
	for _, label := range doc.Find("dt").EachIter() {
		switch strings.TrimSuffix(normalizeNotice(label.Text()), ":") {
		case "現在", "現在価格", "現在の価格":
			value := label.NextFiltered("dd")
			if price := trackingYen(value.Text()); price != "" {
				return price
			}
			// Some auctions also include a tax breakdown within the current-price field.
			if price := trackingYen(value.ChildrenFiltered("span, strong").First().Text()); price != "" {
				return price
			}
		}
	}
	return ""
}
