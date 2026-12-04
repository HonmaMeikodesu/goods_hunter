# Yahoo!フリマ 接入与部署


本实现新增独立的 Yahoo!フリマ FC，并在 goods hunter 中注册 `YahooFleamarket` 平台。

2026-10-23 已完成云端部署和线上接入，验证结果及回滚记录见 [上线记录](yahoo-fleamarket-deployment-2026-10-23.md)。

## 部署

在 [配套采集仓](https://github.com/HonmaMeikodesu/bypass-cloudflare) 使用 `Dockerfile.yahoo-fleamarket` 构建专用镜像，推送到部署环境的镜像仓库。签名 HTTP 触发器和部署参数以该仓的 `s.yahoo-fleamarket.yaml` 为准。先确认平台访问权限和镜像仓库权限。
在 goods hunter 的私有运行环境设置 `YAHOO_FLEAMARKET_FC_URL`，或在私有阿里云配置中设置 `yahooFleamarketUrl`。保留其他平台的采集地址，确认现有签名凭据有权调用新函数。改动接口时对照两仓的请求和响应。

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

先运行配套仓的 `tests/test_yahoo_fleamarket.py` 及本仓的 [集成测试](../scripts/test-integration.sh)。获准验证部署环境时，可运行一次签名检查。

```bash
go run ./cmd/goods-hunter -check-yahoo-fleamarket 'ちいかわ 缶バッジ'
```

站点结构、官方通知替代和访问规则的研究依据见 [调研报告](yahoo-fleamarket-research.md)。
