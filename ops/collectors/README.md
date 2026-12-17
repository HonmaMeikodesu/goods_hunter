# 自托管采集

Goods Hunter 在生产服务器上调度任务。选择自托管模式后，由采集机运行三路浏览器采集，通过出站 SSH 反向转发把每路 HTTP 接口提供给服务器。两个主机上的端口都绑定到 `127.0.0.1`。

| 采集 | 两端回环端口 | 调用路径 |
| --- | --- | --- |
| 通用网页（Mercari、Yahoo 拍卖、骏河屋、Mandarake） | 19000 | `POST /` |
| Yahoo!フリマ | 19001 | `POST /search` |
| 闲鱼 | 19002 | `POST /search` |

## 云电脑

在项目根目录执行。构建需要 amd64 Docker 主机以及旁边的[配套采集仓](https://github.com/HonmaMeikodesu/bypass-cloudflare)，其中的 Chrome、Mihomo 和 GeoIP 文件由 Git LFS 管理。`build.sh` 也接受采集仓的绝对路径。镜像使用 Debian 和 PyPI 的默认软件源。

```bash
./ops/collectors/build.sh
proxy_config="$HOME/.config/goods-hunter/collector-outbound.yaml"

docker run -d --init --restart unless-stopped --name goods-hunter-collector-page \
  --shm-size 256m -p 127.0.0.1:19000:9000 \
  --mount "type=bind,source=$proxy_config,target=/run/secrets/mihomo.yaml,readonly" \
  goods-hunter-collector:local

docker run -d --init --restart unless-stopped --name goods-hunter-collector-yahoo-fleamarket \
  --shm-size 256m -p 127.0.0.1:19001:9000 \
  --mount "type=bind,source=$proxy_config,target=/run/secrets/mihomo.yaml,readonly" \
  goods-hunter-collector:local python /app/code/yahoo_fleamarket_index.py

docker run -d --init --restart unless-stopped --name goods-hunter-collector-xianyu \
  --shm-size 256m -p 127.0.0.1:19002:9000 \
  goods-hunter-collector:local python /app/code/xianyu_index.py
```

Mihomo 配置使用 `mixed-port: 7890`。挂载现有私有代理配置时，容器在启动时读取它。可用 `-e MIHOMO_SELECT_GROUP=auto` 启用采集仓的代理节点选择，组名按实际配置填写。允许浏览器直接访问的环境可以省略代理挂载。

## 反向 SSH

在生产服务器创建专用账号 `goods-hunter-tunnel`，将云电脑专用密钥的公钥加到该账号的 `authorized_keys`。安装 [sshd 配置片段](sshd.conf) 到服务器的 `/etc/ssh/sshd_config.d/`。用 `sshd -t` 验证语法，再用 `sshd -T -C user=goods-hunter-tunnel,host=localhost,addr=127.0.0.1` 检查生效配置。确认仅可远程转发三个指定端口、GatewayPorts 为 no、MaxSessions 为 0 后重载 SSH 服务。如果系统不应用包含文件中的 Match 规则，可改为追加到主配置末尾后重新检查。该账号只可转发上述三个回环端口，客户端以 `-N` 启动。

在云电脑的 `~/.config/goods-hunter/collector-ssh.conf` 配置以下别名。替换主机和密钥路径，并通过可信来源核对生产主机公钥。

```sshconfig
Host goods-hunter-collector
    HostName server.example.com
    User goods-hunter-tunnel
    IdentityFile ~/.ssh/goods-hunter-collector
    IdentitiesOnly yes
```

```bash
install -Dm644 ops/collectors/goods-hunter-collector-tunnel.service \
  "$HOME/.config/systemd/user/goods-hunter-collector-tunnel.service"
systemctl --user daemon-reload
systemctl --user enable --now goods-hunter-collector-tunnel.service
```

需要在退出登录后继续运行时，为云电脑上的隧道用户启用 systemd linger。用 `journalctl --user -u goods-hunter-collector-tunnel.service` 查看连接和重连记录。在生产服务器运行新版 `goods-hunter -check-collectors`，它验证三个 `/health` 响应来自预期的采集器。健康检查验证转发和 HTTP 服务，实际站点访问可用现有的 `-check-yahoo-session`、`-check-yahoo-fleamarket` 或应用任务验证。

## 切换生产

先启动采集机容器和隧道，在生产服务器执行 `goods-hunter -check-collectors`。应用使用[默认采集地址](../../README.zh-CN.md#配置)，自定义端口时需同步设置对应环境变量。

未设置采集端的账号默认使用服务端容器。在 App 的「设置 → 定时采集」可选择「手机」或「服务端容器」，下一轮生效。手机离线时当轮跳过。

普通搜索、手动重试、服务端登录状态检查均使用容器。仅「用手机搜索」和分派给手机的定时任务使用手机网络。
