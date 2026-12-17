# Yahoo!フリマ 接入与部署


Goods Hunter 通过专用采集器支持 `YahooFleamarket` 平台。

## 部署

按[自托管采集](../ops/collectors/README.md)时启动 Yahoo!フリマ 容器，通过 `GOODS_HUNTER_COLLECTOR_YAHOO_FLEAMARKET_URL` 覆盖默认地址。改动接口时对照两仓的请求和响应。

## 注册任务

登录后调用 `POST /goods/registerGoodsWatcher`。以下为示例请求。

```json
{
  "type": "YahooFleamarket",
  "schedule": "*/10 * * * *",
  "searchCondition": {
    "keyword": "ちいかわ 缶バッジ",
    "epoch": 2,
    "minPrice": 300,
    "maxPrice": 3000,
    "excludeKeywords": ["まとめ売り"],
    "notifyExisting": false
  }
}
```

每轮查看有限页数。热门词新增量超出窗口时可能漏报。多实例部署前需要协调任务执行；SMTP 接收成功而确认写库失败时，后续仍可能重发。

## 验证

先运行配套仓的 `tests/test_yahoo_fleamarket.py` 及本仓的[集成测试](../scripts/test-integration.sh)。可用以下命令验证一次实际搜索。

```bash
go run ./cmd/goods-hunter -check-yahoo-fleamarket 'ちいかわ 缶バッジ'
```

站点结构、官方通知替代和访问规则的研究依据见 [调研报告](yahoo-fleamarket-research.md)。
