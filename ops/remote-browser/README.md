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

这个入口负责操作专用容器中的 Chromium。接入定时采集时需要让采集进程使用该浏览器会话。
