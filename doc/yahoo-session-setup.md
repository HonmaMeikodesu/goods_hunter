# Yahoo 拍卖登录会话维护


维护脚本位于 `tools/yahoo-session/session_manager.py`。首次用有界面的 Chrome 手工登录，以后定时启动同一个 profile 的 headless Chrome，访问 `https://auctions.yahoo.co.jp/my`，验证登录后原子更新 Cookie 快照，再退出浏览器。Goods Hunter 每轮读取最新快照并传给[网页采集器](../ops/collectors/README.md)。

## 准备


在运行 goods hunter 的普通 Linux 用户下操作，项目路径示例为 `$HOME/project/goods_hunter`：

```bash
cd "$HOME/project/goods_hunter"
python3 -m venv tools/yahoo-session/.venv
tools/yahoo-session/.venv/bin/pip install -r tools/yahoo-session/requirements.txt
export YAHOO_SESSION_DIR="$HOME/.local/share/goods-hunter/yahoo-session"
export YAHOO_SESSION_FILE="$YAHOO_SESSION_DIR/session.json"
export YAHOO_SESSION_MAX_AGE_SECONDS=172800
```


需要 Python 3.9+、对应的 `python3-venv` 和完整 Google Chrome（默认 `channel=chrome`）。请用普通用户启动，默认启用 Chrome sandbox。也可选 `YAHOO_BROWSER_CHANNEL=chromium` 并用虚拟环境里的 `playwright install chromium` 安装完整 Chromium；两个模式必须选同一 channel。`--no-sandbox` 仅供已有外层隔离且无法启用 sandbox 的容器，不是普通服务器的默认选项。
代理凭据由会话进程的私有环境提供。发生连接问题时，先用 `status` 查看原因码；生产环境的历史兼容性观察见 [部署记录](yahoo-session-deployment-2026-10-29.md)。

## 首次登录：X11 或 noVNC 二选一


### X11


本地需要可用的 X server，服务器 SSH 需要允许 X11 转发。在本地仓库根目录执行以下命令。

```bash
./tools/yahoo-session/login-x11.sh
# 只检查连接与转发，不启动 Chrome、不修改 Cookie：
./tools/yahoo-session/login-x11.sh --check
```


使用 `YAHOO_SSH_HOST` 配置 SSH 别名或 `user@host`，密钥由 SSH 配置、agent 或 `YAHOO_SSH_KEY` 提供。脚本以服务器上的应用用户启动 Chrome，读取该用户的 `~/.config/goods-hunter/yahoo-session.env`，复用日常刷新的 profile、代理和 HTTP/1.1 配置。该环境文件采用 Bash 的 `KEY=value` 写法，由应用用户读取。

在弹出的浏览器中自行完成密码、短信或其他验证，最终回到个人页。验证成功后自动保存并关闭；如果登录态仍有效，窗口可能只显示几秒。保持终端连接，勿提前关闭。默认等待四小时，真正掉登录时才需要重新执行；每天的 headless 刷新会自动复用新会话。刷新期间执行登录会返回 `PROFILE_BUSY`，稍后再试即可。
其余 SSH 和登录选项见 `login-x11.sh --help`。远端需安装本目录的会话工具。

### noVNC（无需本地 X server）


服务器需安装 `xvfb`、`xauth`、`x11vnc`、`novnc`、`websockify`（Debian/Ubuntu 包名）。启动：

```bash
cd "$HOME/project/goods_hunter"
export YAHOO_SESSION_DIR="$HOME/.local/share/goods-hunter/yahoo-session"
bash tools/yahoo-session/login-novnc.sh
```


本地另开终端：

```bash
ssh -N -L 6080:127.0.0.1:6080 user@server
```


本地浏览器打开 `http://127.0.0.1:6080/vnc.html`，连接后手工登录。VNC/WebSocket 只监听服务器 loopback，端口分别 5901/6080，登录结束关闭。该脚本依赖 SSH 隧道认证，没有另外设置 VNC 密码，适合可信本机用户环境；不要反向代理或公开这些端口。`YAHOO_NOVNC_WEB` 可覆盖 noVNC 静态文件目录，`YAHOO_SESSION_PYTHON` 可覆盖 Python 路径。

## 验证后接入应用


先运行一次 headless 刷新，再通过网页采集器验证会话。

```bash
tools/yahoo-session/.venv/bin/python tools/yahoo-session/session_manager.py refresh
tools/yahoo-session/.venv/bin/python tools/yahoo-session/session_manager.py status
go run ./cmd/goods-hunter -check-yahoo-session
```


确认会话工具报告 `ready` 后，核对采集容器读取的会话。将绝对路径的 `YAHOO_SESSION_FILE` 放入 **goods hunter 自身的启动环境** 后重启应用一次。配置的快照有效期需要覆盖两次定时刷新之间的间隔。

## 每天自动刷新


提供 systemd **用户级** service/timer 模板。默认项目路径 `%h/project/goods_hunter`，路径不同时修改 unit。先完成上面的登录和手工验证，再启用：

```bash
mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/goods-hunter"
install -m 600 /dev/null "$HOME/.config/goods-hunter/yahoo-session.env"
```


编辑环境文件，填入实际绝对路径（EnvironmentFile 不展开 `$HOME`）：

```ini
YAHOO_SESSION_DIR=/home/YOUR_USER/.local/share/goods-hunter/yahoo-session
# 按需添加 YAHOO_AUTH_SELECTOR、YAHOO_BROWSER_PROXY 等
```


这个文件只供会话维护 unit 使用；主应用环境仍需独立配置。

```bash
cp tools/yahoo-session/yahoo-session.service tools/yahoo-session/yahoo-session.timer "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now yahoo-session.timer
systemctl --user list-timers yahoo-session.timer
journalctl --user -u yahoo-session.service -n 20
```


若 SSH 退出后仍需保持用户级定时器运行，由管理员为该用户启用 `loginctl enable-linger`。刷新间隔以 [systemd 定时器](../tools/yahoo-session/yahoo-session.timer) 为准。

## 排查与回退


`status` 不启动浏览器，不输出 Cookie；返回状态、成功/尝试时间、错误码和 Cookie 数量。`NEEDS_LOGIN` 重新执行 `login`；`DISPLAY_REQUIRED` 检查 X11 或使用 noVNC；`AUTH_UNVERIFIED` 检查真实登录状态和选择器；`NETWORK_ERROR` 检查代理及上游连接；`BROWSER_ERROR` 检查 Chrome、sandbox、依赖、代理。浏览器原始异常可能含凭据，因此不会直接写日志。

回退时停止 `yahoo-session.timer`，删除主应用环境中的 `YAHOO_SESSION_FILE` 后重启，即恢复旧 `src/private/yahoo.json` Cookie 方式（也可用 `YAHOO_COOKIE_FILE` 指定路径）。旧文件现在也按扫描动态读取。Profile 和 JSON 都是登录凭据，不要提交、分享或附到日志中。

## 本地验证


```bash
go test ./internal/market ./internal/hunter
python3 -m unittest discover -s tools/yahoo-session -p 'test_*.py' -v
YAHOO_TEST_BROWSER=1 xvfb-run -a tools/yahoo-session/.venv/bin/python -m unittest discover -s tools/yahoo-session -p 'test_*.py' -v
```

测试使用合成 Cookie 和页面，不访问真实 Yahoo 账号。[历史验收](yahoo-session-deployment-2026-10-29.md#真实验收与修正) 记录真实环境覆盖范围。
