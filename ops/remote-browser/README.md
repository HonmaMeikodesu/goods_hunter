# 容器浏览器

在 Android App 的「设置 → 容器浏览器」可直接操作为该帐号配置的 Chromium。用 noVNC 侧栏的键盘按钮输入网址或登录信息，然后按站点提示完成登录或人工验证。「关闭」结束本次远程操作。Chromium 继续运行，浏览器资料保存在该帐号的 Docker 卷。

## 在浏览器主机启动

从仓库根目录运行。镜像包含 Chromium、虚拟显示器和 noVNC。每个帐号使用一个独立容器、网络、资料卷和回环端口。

```bash
docker build -t goods-hunter-remote-browser:local ops/remote-browser
docker network create goods-hunter-browser-owner
docker run -d --init --restart unless-stopped --name goods-hunter-browser-owner \
  --network goods-hunter-browser-owner --cap-drop ALL --security-opt no-new-privileges \
  --shm-size 256m --publish 127.0.0.1:19100:6080 \
  --mount type=volume,source=goods-hunter-browser-owner,target=/profile \
  goods-hunter-remote-browser:local
```

可以在镜像名后提供启动网址。容器以普通用户运行 Chromium，并以容器作为进程隔离边界。浏览器资料卷包含站点登录态，按帐号单独保管。

## 在 Goods Hunter 服务器接入

两台机器运行时，从浏览器主机向服务器做反向 SSH 转发，让 Go 服务通过服务器的 `127.0.0.1:19100` 访问容器。使用专用凭据，并为 SSH 帐号在服务器端限制 `PermitListen 127.0.0.1:19100`。

```bash
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -R 127.0.0.1:19100:127.0.0.1:19100 browser-tunnel@server.example.com
```

在 Go 服务的私有配置目录（默认 `src/private/`）写入 `remote-browsers.json`，键是实际登录 Goods Hunter 的帐号，值是 Go 所在主机的回环地址。每个帐号配置自己的端口和容器。

```json
{
  "owner@example.com": "127.0.0.1:19100"
}
```

用 `goods-hunter -check` 验证配置，再重启应用。App 的 HTTPS 入口需转发 `/api/mobile/` 下的 HTTP 和 WebSocket 请求。Go 根据 App 登录帐号发放一次性凭证，有效期一分钟。远程查看会话最长十五分钟，关窗或退出登录会撤销该会话。给 Android 安装包含此功能的新版 APK 后，已配置帐号可在设置中打开入口。

## 可选，使用同一浏览器采集和续登

默认浏览器仅供远程操作。需要从手机处理容器采集的登录或验证时，使用下面的镜像替换该账号的独立浏览器，保留原来的专属资料卷和网络。一个卷只能由一个运行中的浏览器使用。以下示例假定已按上文构建基础镜像、创建网络，旧浏览器已停止。

在与基础镜像同架构的 Linux 主机上，从项目根目录构建。脚本使用本机独立版 Node.js 22 和 npm，只将镜像运行所需的文件交给 Docker。

```bash
./ops/remote-browser/build-collector.sh
docker run -d --init --restart unless-stopped --name goods-hunter-profile-owner \
  --network goods-hunter-browser-owner --cap-drop ALL --security-opt no-new-privileges \
  --shm-size 512m -p 127.0.0.1:19100:6080 -p 127.0.0.1:19110:6090 \
  --mount type=volume,source=goods-hunter-browser-owner,target=/profile \
  goods-hunter-profile:local
```

保留 `remote-browsers.json` 的查看端口 `19100`。在同一私有目录新增 `profile-collectors.json`，同一个账号填写同一个容器的采集端口。

```json
{
  "owner@example.com": "127.0.0.1:19110"
}
```

跨主机时，在专用 SSH 隧道增加 `-R 127.0.0.1:19110:127.0.0.1:19110` 及对应的 PermitListen。采集接口仅供 Go 服务使用，不对公网或其他容器开放。每个账号使用独立的端口对、网络和资料卷。用 `goods-hunter -check-collectors` 核对采集端点后重启 Go 服务。

绑定后，该账号的服务端搜索、追踪和远程操作共用这个 Chromium 的登录态和出口。浏览器所在主机需具备目标站点的网络访问能力。既有的全局 Yahoo 会话、手机 Cookie 和手机代理均不会转入该浏览器。未绑定账号继续使用原有三路采集器。

站点明确要求登录或验证时，点 App 的容器提醒会打开受阻的任务页。完成操作后关闭远程窗口，下一轮成功后提醒自动解除。容器异常按账号、任务暂存在 Go 进程内。服务重启会清空这些状态，后续采集可重新触发。
