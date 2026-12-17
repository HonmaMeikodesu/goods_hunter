# 闲鱼接入与部署

## 部署

按[自托管采集](../ops/collectors/README.md)时启动闲鱼容器，通过 `GOODS_HUNTER_COLLECTOR_XIANYU_URL` 覆盖默认地址。改动接口时对照两仓的请求和响应。平台访问规则见[接入调研](xianyu-research.md)。

## 注册任务

登录后调用 `POST /goods/registerGoodsWatcher`。以下为示例请求。

```json
{
  "type": "Xianyu",
  "schedule": "*/15 * * * *",
  "searchCondition": {
    "keyword": "本间芽衣子",
    "includeKeywords": ["手办"],
    "excludeKeywords": ["求购", "收购"],
    "minPrice": 10,
    "maxPrice": 500,
    "notifyExisting": false
  }
}
```

任务价格范围单位为元，可用标题包含词和排除词缩小匹配范围。采集只覆盖第一页，新商品超过一页时可能漏报，交易状态以商品页面为准。多实例部署前需协调任务调度。

## 验证

分别运行配套仓的 `tests/test_xianyu.py` 和本仓的 [集成测试](../scripts/test-integration.sh)。真实环境的验收及失败观察见 [部署记录](xianyu-deployment-2026-11-03.md)，生产时刻表与邮件修复见 [后续记录](xianyu-notification-fix-2026-11-03.md)。
