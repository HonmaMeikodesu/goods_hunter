package market

import (
	"net/url"
	"strings"
)

// sameYahooPhoneSearch accepts the keyword and category route only when the
// final URL still proves the sort and other conditions of the saved search.
// Yahoo's default recommendation order cannot substitute for an explicit sort.
func sameYahooPhoneSearch(target, final string) bool {
	const searchPath = "/search/search"
	expected, err := url.Parse(target)
	if err != nil || expected.Scheme != "https" || expected.Hostname() != "auctions.yahoo.co.jp" ||
		expected.User != nil || port(expected) != "443" || strings.TrimRight(expected.EscapedPath(), "/") != searchPath {
		return false
	}
	actual, err := url.Parse(final)
	if err != nil || actual.Scheme != expected.Scheme || actual.Hostname() != expected.Hostname() ||
		actual.User != nil || port(actual) != port(expected) {
		return false
	}
	suffix, canonical := strings.CutPrefix(strings.TrimRight(actual.EscapedPath(), "/"), searchPath+"/")
	encodedKeyword, category, hasCategory := strings.Cut(suffix, "/")
	if !canonical || !hasCategory || category == "" || strings.Trim(category, "0123456789") != "" {
		return false
	}
	keyword, err := url.PathUnescape(encodedKeyword)
	if err != nil || keyword == "" {
		return false
	}
	want, ok := singleYahooPhoneQuery(expected.RawQuery)
	if !ok || keyword != want.Get("p") || keyword != want.Get("va") ||
		category != yahooPhoneCategory(want.Get("auccat")) || want.Get("s1") == "" || want.Get("o1") == "" {
		return false
	}
	got, ok := singleYahooPhoneQuery(actual.RawQuery)
	if !ok || (got.Has("p") && got.Get("p") != keyword) ||
		(got.Has("auccat") && yahooPhoneCategory(got.Get("auccat")) != category) {
		return false
	}
	for key, firstPageValue := range yahooRules.QueryDefaults {
		if (want.Has(key) && want.Get(key) != firstPageValue) || (got.Has(key) && got.Get(key) != firstPageValue) {
			return false
		}
	}
	for key, values := range want {
		switch key {
		case "p", "auccat", "b", "n":
			// Verified via the canonical path or the first-page defaults above.
		default:
			if !got.Has(key) || got.Get(key) != values[0] {
				return false
			}
		}
	}
	for key := range got {
		switch key {
		case "p", "auccat", "b", "n":
		default:
			if !want.Has(key) {
				return false
			}
		}
	}
	return true
}

func singleYahooPhoneQuery(rawQuery string) (url.Values, bool) {
	query, err := url.ParseQuery(rawQuery)
	if err != nil {
		return nil, false
	}
	for _, values := range query {
		if len(values) != 1 {
			return nil, false
		}
	}
	return query, true
}

func yahooPhoneCategory(category string) string {
	if category == "" {
		return "0"
	}
	return category
}
