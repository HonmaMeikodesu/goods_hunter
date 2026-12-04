# 闲鱼接入与部署

## 部署

在 [配套采集仓](https://github.com/HonmaMeikodesu/bypass-cloudflare) 使用 `Dockerfile.xianyu` 构建专用镜像，推送到部署环境的镜像仓库。部署参数以该仓的 `s.xianyu.yaml` 为准。先确认平台访问权限，许可和历史观察见 [接入调研](xianyu-research.md)。
在 goods hunter 的私有运行环境设置 `XIANYU_FC_URL`，或在私有阿里云配置中设置 `xianyuUrl`。确认现有签名凭据有权调用新函数，并保留其他平台的采集地址。改动接口时对照两仓的请求和响应。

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
