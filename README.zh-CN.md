# 谷子猎手

谷子猎手订阅 Mercari、Yahoo!オークション、骏河屋、Mandarake、Yahoo!フリマ和闲鱼的商品搜索，定时采集并去重。Mercari、Yahoo!オークション、骏河屋和 Mandarake 还支持单品监控。

[Android App](mobile/README.md) 实时显示服务端定时发现的新品和单品监控变化，可开启系统通知。随时可以手动触发服务端搜索、按站点重试，或用手机搜索补充结果。

## 构建与运行

Go 版本见 [go.mod](go.mod)。可复用 Midway 的 MySQL、Redis 和 SMTP 配置与数据。浏览器采集部署见[自托管采集](ops/collectors/README.md)。

```bash
mkdir -p bin
go build -trimpath -o bin/goods-hunter ./cmd/goods-hunter
export GOODS_HUNTER_MYSQL_DSN='<user>:<password>@tcp(127.0.0.1:3306)/goods_hunter'
export GOODS_HUNTER_REDIS_URL='redis://127.0.0.1:6379/0'
bin/goods-hunter -check
bin/goods-hunter
```

默认监听 `:7001`。生产环境请保留 Redis 的认证设置和库号，例如 `redis://:<URL 编码后的密码>@127.0.0.1:6379/0`。新环境先创建字符集为 `utf8mb4` 的 MySQL 数据库，然后运行 `bin/goods-hunter -init-db` 建表。

从旧版升级数据库时，用具备建表和改表权限的账号运行新版 `-init-db`，再用应用账号执行 `-check` 并切换版本。

## 配置

Go 版默认从 `src/private/` 读取既有配置，可用 `GOODS_HUNTER_CONFIG_DIR` 指定其他绝对路径。

| 文件 | 字段或用途 |
| --- | --- |
| `server.json` | `serverHost` 用于邮件链接。可用 `GOODS_HUNTER_PUBLIC_URL` 覆盖，支持完整的 HTTPS 地址 |
| `email.json` | `host`、`user`、`password`、`systemOwner`、`contactSystemOwner`。沿用隐式 TLS SMTP，默认 465 端口 |
| `yahoo.json` | 旧 Yahoo Cookie 文件。托管会话使用 `YAHOO_SESSION_FILE`，详见 [Yahoo 会话维护](doc/yahoo-session-setup.md) |

服务端默认使用下表的三个容器入口。修改地址后重启服务生效。

升级前先运行新版 `-init-db`，新增 `scheduled_collector` 表。可在 [App 定时采集](mobile/README.md#定时采集) 中按账号统一切换全部定时搜索和单品追踪，保存后无需重启。未选择时跟随服务默认值，已保存的选择优先。切到服务端容器会验证三个健康检查。切到手机后，只向在线 App 派发任务，离线本轮作废。手动服务端搜索和 Yahoo 服务端会话检查仍走默认采集后端。

| 自托管采集环境变量 | 默认值 |
| --- | --- |
| `GOODS_HUNTER_COLLECTOR_PAGE_URL` | `http://127.0.0.1:19000/` |
| `GOODS_HUNTER_COLLECTOR_YAHOO_FLEAMARKET_URL` | `http://127.0.0.1:19001/search` |
| `GOODS_HUNTER_COLLECTOR_XIANYU_URL` | `http://127.0.0.1:19002/search` |

明文 HTTP 采集地址使用回环地址。使用 `bin/goods-hunter -check-collectors` 检查自托管入口。部署和验证步骤见[自托管采集](ops/collectors/README.md#切换生产)。

`GOODS_HUNTER_ADDR` 可覆盖监听地址。HTTPS 部署请将公开地址设为 HTTPS，以便登录 Cookie 带上 `Secure`。需要兼容 Egg 签发和校验的 `loginState.sig` 时，设置 `GOODS_HUNTER_COOKIE_KEY` 为原应用的 Cookie 签名密钥。

App 使用登录时配置的 HTTPS 地址获取更新。「开启系统通知」的用法见 [实时推送](mobile/README.md#实时推送)。

## 从 Midway 切换

1. 使用数据库备份或副本运行 `bin/goods-hunter -init-db`，再运行 `-check` 检查既有 MySQL 表、Redis 和任务配置。
2. 停止旧应用，再让单个 Go 进程连接原有 MySQL 和 Redis。应用按北京时间调度，App 显示昨日搜索采集的成功率。
3. 使用原账号登录，检查既有任务列表，再验证一轮采集和通知。Yahoo 托管会话继续由 [现有会话工具](doc/yahoo-session-setup.md) 刷新。

回滚时先停止 Go 进程，再启动旧版本并连接同一数据库和 Redis。Go 版生成的待确认注册只保存密码摘要，回滚后这部分未完成注册需重新提交。发布 Go 程序仅需二进制文件和私有配置目录，部署前设置相应的绝对路径与进程环境。

## 验证与入口

```bash
go test ./...
./scripts/test-integration.sh
./ops/collectors/build.sh
GOODS_HUNTER_TEST_COLLECTOR=../bypass-cloudflare ./scripts/test-integration.sh
```

集成脚本使用本机已有的 MySQL、Redis 和可选采集镜像。它在临时库中测试账号、任务、断线重连时的通知补接和昨日采集统计。采集测试使用配套仓库的 HTTP 处理器和本地页面夹具。

- [Yahoo!フリマ接入及任务示例](doc/yahoo-fleamarket-setup.md)
- [闲鱼接入及任务示例](doc/xianyu-setup.md)
- [Yahoo 拍卖登录与会话维护](doc/yahoo-session-setup.md)
