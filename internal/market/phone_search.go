package market

import (
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

type PhoneSearchPage struct {
	PageURL string            `json:"pageUrl"`
	Items   []PhoneSearchItem `json:"items"`
}

type PhoneSearchItem struct {
	Href        string `json:"href"`
	Name        string `json:"name"`
	Image       string `json:"image"`
	Price       string `json:"price"`
	PriceUnit   string `json:"priceUnit,omitempty"`
	MarketPrice string `json:"marketPrice"`
	BuyNow      string `json:"buyNow"`
	BidCount    string `json:"bidCount"`
	Status      string `json:"status"`
}

type phoneSiteRules struct {
	page     pageRules
	readItem func(PhoneSearchItem) (model.Item, error)
}

// XianyuPhoneRejection describes a validation failure without exposing submitted data.
type XianyuPhoneRejection struct {
	cause  Failure
	reason string
	row    int
}

func (r XianyuPhoneRejection) Error() string {
	if r.row > 0 {
		return fmt.Sprintf("闲鱼上传的第 %d 件商品%s。", r.row, r.reason)
	}
	return r.reason
}

func (r XianyuPhoneRejection) Unwrap() error { return r.cause }

var phoneSites = map[model.Site]phoneSiteRules{
	model.Surugaya: {surugayaRules, surugayaPhoneItem},
	model.Yahoo:    {yahooRules, yahooPhoneItem},
	model.Mercari: {
		pageRules{QueryKeys: []string{"keyword", "sort", "order", "page_token"}},
		mercariPhoneItem,
	},
	model.Mandarake: {mandarakeRules, mandarakePhoneItem},
	model.YahooFleamarket: {
		pageRules{
			QueryKeys:     []string{"withSpeller", "sort", "order", "open", "page"},
			QueryDefaults: map[string]string{"page": "1"},
		},
		fleamarketPhoneItem,
	},
	model.Xianyu: {
		pageRules{QueryKeys: []string{"q", "page"}, QueryDefaults: map[string]string{"page": "1"}},
		xianyuPhoneItem,
	},
}

func SupportsPhoneSearch(site model.Site) bool {
	_, ok := phoneSites[site]
	return ok
}

// SurugayaPhoneItems validates results from the first page of the saved search.
func SurugayaPhoneItems(condition model.Condition, page PhoneSearchPage) ([]model.Item, error) {
	return PhoneSearchItems(model.Surugaya, condition, page)
}

// YahooPhoneItems validates Yahoo!オークション results against the saved search.
func YahooPhoneItems(condition model.Condition, page PhoneSearchPage) ([]model.Item, error) {
	return PhoneSearchItems(model.Yahoo, condition, page)
}

// PhoneSearchItems validates the page and applies the original task filters.
func PhoneSearchItems(site model.Site, condition model.Condition, page PhoneSearchPage) ([]model.Item, error) {
	rules, supported := phoneSites[site]
	if !supported {
		return nil, TargetMismatch
	}
	if err := phonePageError(site, condition, page.PageURL, rules.page); err != nil {
		return nil, err
	}
	if page.Items == nil || len(page.Items) > 120 {
		if site == model.Xianyu {
			return nil, XianyuPhoneRejection{cause: InvalidItems, reason: "闲鱼上传的商品列表缺失或超过 120 件。"}
		}
		return nil, InvalidItems
	}
	items := make([]model.Item, 0, len(page.Items))
	var firstRejection error
	readable := 0
	for i, row := range page.Items {
		item, err := rules.readItem(row)
		if err != nil {
			if rejection, ok := err.(XianyuPhoneRejection); ok {
				if firstRejection == nil {
					rejection.row = i + 1
					firstRejection = rejection
				}
				continue
			}
			return nil, err
		}
		readable++
		if site.UsesBaseline() && !condition.Matches(item.Name, item.Amount) {
			continue
		}
		items = append(items, item)
	}
	if readable == 0 && firstRejection != nil {
		return nil, firstRejection
	}
	return deduplicate(items), nil
}

func phonePageError(site model.Site, condition model.Condition, rawURL string, rules pageRules) error {
	field := "address"
	if len(rawURL) <= 4096 {
		if actual, err := url.Parse(rawURL); err == nil && actual.User == nil {
			target := SearchURL(site, condition)
			field = searchMismatch(target, rawURL, rules)
			if field == "address" && site == model.Yahoo && sameYahooPhoneSearch(target, rawURL) {
				return nil
			}
		}
	}
	if field == "" {
		return nil
	}
	if site != model.Xianyu {
		return TargetMismatch
	}
	reason := "闲鱼搜索页地址无效或与已保存任务的搜索地址不符。"
	switch field {
	case "q":
		reason = "闲鱼搜索页的关键词参数重复或与已保存任务不符。"
	case "page":
		reason = "闲鱼搜索页的页码参数重复或与任务要求的第一页不符。"
	}
	return XianyuPhoneRejection{cause: TargetMismatch, reason: reason}
}

func surugayaPhoneItem(row PhoneSearchItem) (model.Item, error) {
	name := strings.TrimSpace(row.Name)
	price, marketPrice := strings.TrimSpace(row.Price), strings.TrimSpace(row.MarketPrice)
	match := surugayaProduct.FindStringSubmatch(row.Href)
	link := resolveURL(surugayaURL, row.Href)
	target, err := url.Parse(link)
	if len(row.Href) > 255 || match == nil || err != nil || !isSurugayaHTTPS(target) || target.Hostname() != "www.suruga-ya.jp" ||
		strings.TrimSuffix(target.Path, "/") != match[1] ||
		name == "" || utf8.RuneCountInString(name) > 255 || utf8.RuneCountInString(price) > 255 || utf8.RuneCountInString(marketPrice) > 255 {
		return model.Item{}, InvalidItems
	}
	image := ""
	if len(row.Image) <= 2048 {
		resolved := resolveURL(surugayaURL, row.Image)
		if parsed, err := url.Parse(resolved); err == nil && isSurugayaHTTPS(parsed) {
			image = resolved
		}
	}
	// Keep the raw href for existing records and distinguish the detail and shop offer links.
	return model.Item{ID: row.Href, URL: link, Name: name, Image: image, Price: price, MarketPrice: marketPrice}, nil
}

func isSurugayaHTTPS(target *url.URL) bool {
	host := target.Hostname()
	return target.Scheme == "https" && target.User == nil && port(target) == "443" &&
		(host == "suruga-ya.jp" || strings.HasSuffix(host, ".suruga-ya.jp"))
}

func yahooPhoneItem(row PhoneSearchItem) (model.Item, error) {
	name := strings.TrimSpace(row.Name)
	target, err := url.Parse(resolveURL(yahooURL, row.Href))
	if len(row.Href) > 2048 || err != nil || target.Scheme != "https" || target.User != nil || port(target) != "443" ||
		(target.Hostname() != "auctions.yahoo.co.jp" && target.Hostname() != "page.auctions.yahoo.co.jp") ||
		name == "" || utf8.RuneCountInString(name) > 255 {
		return model.Item{}, InvalidItems
	}
	match := yahooID.FindStringSubmatch(target.Path)
	if match == nil || len(match[1]) > 255 || target.EscapedPath() != target.Path {
		return model.Item{}, InvalidItems
	}
	amount, priceErr := yahooPhoneNumber(row.Price)
	buyNow, buyErr := yahooPhoneNumber(row.BuyNow)
	bids, bidsErr := yahooPhoneNumber(row.BidCount)
	if amount == nil {
		amount = buyNow
	}
	if amount == nil || priceErr != nil || buyErr != nil || bidsErr != nil {
		return model.Item{}, InvalidItems
	}

	image := ""
	if len(row.Image) <= 2048 {
		resolved := resolveURL(yahooURL, row.Image)
		if parsed, err := url.Parse(resolved); err == nil && parsed.Scheme == "https" && port(parsed) == "443" &&
			(strings.HasSuffix(parsed.Hostname(), ".yimg.jp") || strings.HasSuffix(parsed.Hostname(), ".yahoo.co.jp")) {
			image = resolved
		}
	}
	id := match[1]
	return model.Item{ID: id, Name: name, URL: "https://page.auctions.yahoo.co.jp/jp/auction/" + id,
		Amount: *amount, BuyNow: buyNow, BidCount: bids, Image: image}, nil
}

func yahooPhoneNumber(value string) (*int64, error) {
	if value == "" {
		return nil, nil
	}
	// The auction record stores prices and bid counts in signed INT columns.
	number, err := strconv.ParseUint(value, 10, 31)
	if err != nil {
		return nil, err
	}
	normalized := int64(number)
	return &normalized, nil
}

var (
	mandarakePhoneID = regexp.MustCompile(`^[0-9]{1,30}$`)
	fleaPhonePath    = regexp.MustCompile(`^/item/([A-Za-z0-9_-]{1,200})$`)
)

func phoneProductURL(base, href string) (*url.URL, error) {
	if len(href) > 2048 {
		return nil, InvalidItems
	}
	target, err := url.Parse(resolveURL(base, href))
	if err != nil || target.Scheme != "https" || target.User != nil || port(target) != "443" {
		return nil, InvalidItems
	}
	return target, nil
}

func phoneProductName(raw string) string {
	name := strings.TrimSpace(raw)
	if utf8.RuneCountInString(name) > 255 {
		return ""
	}
	return name
}

func phoneProductImage(base, raw string, domains ...string) string {
	target, err := phoneProductURL(base, raw)
	if err != nil {
		return ""
	}
	host := target.Hostname()
	for _, domain := range domains {
		if host == domain || strings.HasSuffix(host, "."+domain) {
			return target.String()
		}
	}
	return ""
}

func mercariPhoneItem(row PhoneSearchItem) (model.Item, error) {
	target, err := phoneProductURL(mercariURL, row.Href)
	name := phoneProductName(row.Name)
	if err != nil || target.Hostname() != "jp.mercari.com" || name == "" {
		return model.Item{}, InvalidItems
	}
	id := mercariID.FindStringSubmatch(target.EscapedPath())
	if id == nil || len(id[1]) > 255 || (row.Status != "STATUS_ON_SALE" && row.Status != "STATUS_SOLD_OUT") {
		return model.Item{}, InvalidItems
	}
	price := row.Price
	if price != "" {
		amount, err := strconv.ParseUint(price, 10, 53)
		if err != nil {
			return model.Item{}, InvalidItems
		}
		price = strconv.FormatUint(amount, 10)
	}
	return model.Item{ID: id[1], Name: name, URL: mercariURL + target.Path,
		Price: price, Status: row.Status, Image: phoneProductImage(mercariURL, row.Image, "mercdn.net", "mercari-shops-static.com")}, nil
}

func mandarakePhoneItem(row PhoneSearchItem) (model.Item, error) {
	target, err := phoneProductURL(mandarakeURL, row.Href)
	name, price := phoneProductName(row.Name), strings.TrimSpace(row.Price)
	if err != nil || target.Hostname() != "order.mandarake.co.jp" || target.EscapedPath() != "/order/detailPage/item" ||
		name == "" || utf8.RuneCountInString(price) > 255 {
		return model.Item{}, InvalidItems
	}
	ids := target.Query()["itemCode"]
	if len(ids) != 1 || !mandarakePhoneID.MatchString(ids[0]) {
		return model.Item{}, InvalidItems
	}
	id := ids[0]
	return model.Item{ID: id, Name: name, URL: mandarakeURL + "/order/detailPage/item?itemCode=" + id + "&deviceId=1",
		Price: price, Image: phoneProductImage(mandarakeURL, row.Image, "mandarake.co.jp")}, nil
}

func fleamarketPhoneItem(row PhoneSearchItem) (model.Item, error) {
	target, err := phoneProductURL(fleaURL, row.Href)
	name := phoneProductName(row.Name)
	amount, priceErr := strconv.ParseUint(row.Price, 10, 53)
	if err != nil || priceErr != nil || target.Hostname() != "paypayfleamarket.yahoo.co.jp" || name == "" || row.Status != "OPEN" {
		return model.Item{}, InvalidItems
	}
	id := fleaPhonePath.FindStringSubmatch(target.EscapedPath())
	if id == nil {
		return model.Item{}, InvalidItems
	}
	return model.Item{ID: id[1], Name: name, URL: fleaItem + id[1], Amount: int64(amount),
		Status: row.Status, Image: phoneProductImage(fleaURL, row.Image, "yimg.jp")}, nil
}

func xianyuPhoneItem(row PhoneSearchItem) (model.Item, error) {
	target, err := phoneProductURL(xianyuURL, row.Href)
	if err != nil || target.Hostname() != "www.goofish.com" || target.EscapedPath() != "/item" {
		return model.Item{}, XianyuPhoneRejection{cause: InvalidItems, reason: "的详情链接无效"}
	}
	ids := target.Query()["id"]
	if len(ids) != 1 || !xianyuID.MatchString(ids[0]) {
		return model.Item{}, XianyuPhoneRejection{cause: InvalidItems, reason: "的详情链接缺少有效且唯一的商品编号"}
	}
	name := strings.TrimSpace(row.Name)
	if name == "" {
		return model.Item{}, XianyuPhoneRejection{cause: InvalidItems, reason: "的标题为空"}
	}
	// xianyu_goods_record.name is MySQL TEXT, whose limit is in bytes.
	if len(name) > 65535 {
		return model.Item{}, XianyuPhoneRejection{cause: InvalidItems, reason: "的 UTF-8 标题超过 65535 字节的存储上限"}
	}
	amount, err := strconv.ParseUint(row.Price, 10, 53)
	if err != nil || !validXianyuPriceUnit(row.PriceUnit) {
		return model.Item{}, XianyuPhoneRejection{cause: InvalidItems, reason: "的价格无效"}
	}
	id := ids[0]
	return model.Item{ID: id, Name: name, URL: xianyuItem + id, Amount: int64(amount), PriceUnit: row.PriceUnit,
		Image: phoneProductImage(xianyuURL, row.Image, "alicdn.com", "goofish.com")}, nil
}
