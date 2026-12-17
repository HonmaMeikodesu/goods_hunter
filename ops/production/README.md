# 当前服务器配置

## 主应用发布

上线门禁见 [GitHub Actions](../../.github/workflows/goods-hunter.yml) 和 [部署程序](deploy.py)。检查周期见 [systemd timer](systemd/goods-hunter-deploy.timer)。

安装后由 `/opt/goods-hunter/current` 指向当前版本，生产配置位于 `/etc/goods-hunter/production.env`。构建或启动验证失败时，可在 GitHub 重新运行对应提交的流水线以重试。

数据库升级使用 [迁移步骤](../../README.zh-CN.md#构建与运行)。旧版服务可在增加扫描记录任务 ID 后继续运行。

发布记录可以用 `journalctl -u goods-hunter-deploy.service` 查看。服务器安装时将 `deploy.py` 放到 `/usr/local/sbin/goods-hunter-deploy`，将 `build.sh` 放到 `/usr/local/libexec/goods-hunter-build`，并安装 [systemd 单元](systemd/)。

生产构建默认通过 Goproxy.cn 下载 Go 模块。构建进程可设置 `GOPROXY` 覆盖。

## 自托管采集

服务端默认通过回环端口连接采集容器。使用 `-check` 检查数据库、Redis 和任务，使用 `-check-collectors` 单独验证三路采集。部署步骤见[自托管采集](../collectors/README.md)。

## App 的 HTTPS 入口

App 的 HTTPS 入口通过专用 Cloudflare Tunnel 转发 `/api/mobile/` 到本机 `127.0.0.1:7001`。隧道由 `goods-hunter-tunnel.service` 运行。部署域名放在 `/etc/goods-hunter-tunnel.yml`，专用运行凭据放在 `/etc/goods-hunter/tunnel.env`。

App 连接码和更新目录通过 `/etc/goods-hunter/production.env` 配置。`/opt/goods-hunter/mobile-updates` 由 root 管理，供 Go 服务只读分发安装包和签名热更新。发布步骤见 [Android App](../../mobile/README.md)。

App 登录会话没有固定有效期。要让所有设备重新登录，请在生产配置中换用一个新的连接码，然后重启 `goods-hunter.service`。原连接码对应的 App 会话和下载授权随即失效。App 内的「退出登录」只撤销当前会话。

## Yahoo 会话

`systemd/` 保存 `wangming` 用户启用的 Yahoo 会话单元，便于核对部署。刷新周期为每天一次，主应用通过 `YAHOO_SESSION_MAX_AGE_SECONDS=172800` 使用 48 小时快照有效期。

这些生产单元启用了本机私有代理；通用安装模板仍位于 `tools/yahoo-session/`，可以按其他环境选择不同代理。

服务器上的 `~/.config/goods-hunter/yahoo-session.env` 使用下面的非敏感设置（路径按部署用户调整）：

```ini
YAHOO_SESSION_DIR=/home/wangming/.local/share/goods-hunter/yahoo-session
YAHOO_BROWSER_CHANNEL=chrome
YAHOO_BROWSER_PROXY=http://127.0.0.1:17890
YAHOO_BROWSER_DISABLE_HTTP2=1
```

goods hunter 自身的进程环境还需设置 `YAHOO_SESSION_FILE` 与 `YAHOO_SESSION_MAX_AGE_SECONDS`。会话 service 的 EnvironmentFile 只供会话工具使用。代理节点、账号 Cookie 和 SSH 密钥存放在私有运行环境中。
