package market

import (
	"context"

	"github.com/HonmaMeikodesu/goods_hunter/internal/config"
	"github.com/HonmaMeikodesu/goods_hunter/internal/model"
)

// Each profile endpoint is paired with exactly one account's remote desktop.
// The browser owns its session. Never inject the shared Yahoo snapshot.
func NewProfile(address string) *Client {
	base := "http://" + address
	c := New(config.Collector{PageURL: base + "/page", YahooFleamarketURL: base + "/flea"}, config.Yahoo{})
	c.profile = base
	return c
}

func (c *Client) OpenRepair(ctx context.Context, target string) error {
	var result struct{ Success bool }
	if err := c.invoke(ctx, c.profile+"/repair", map[string]string{"target_url": target}, &result); err != nil {
		return err
	}
	if !result.Success {
		return InvalidResponse
	}
	return nil
}

func (c *Client) profileXianyu(ctx context.Context, condition model.Condition) ([]model.Item, error) {
	var page PhoneSearchPage
	if err := c.invoke(ctx, c.profile+"/xianyu", map[string]string{"target_url": SearchURL(model.Xianyu, condition)}, &page); err != nil {
		return nil, err
	}
	return PhoneSearchItems(model.Xianyu, condition, page)
}
