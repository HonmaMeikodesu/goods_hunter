# 谷子猎手 Android App

首次登录填写自己的 HTTPS 服务地址、现有邮箱、密码和连接码。会话和服务地址存入 Android SecureStore。

「发现」显示未看的商品动态。点商品卡片可打开原商品页，左滑卡片后点「删除」可移除单条待看动态。在「设置」打开「主动模式」后，可到「搜索」点「搜索最新商品」，立即执行该账号的搜索订阅。每个失败的站点都有自己的「重试」按钮，仅重跑该站点失败的订阅。

点站点名称可展开该站的定时任务。骏河屋标出开启成人模式的任务。Yahoo! オークション的「その他」标为「含成人分类」，已核实的成人分类标为「仅成人」。每个任务的「去原站搜索」会用该任务的关键词和站点分类打开搜索页。

站点和任务显示的「成功率」按北京时间统计昨日全天的采集记录。站点统计该站全部采集，任务统计该任务的采集。没有记录时显示「成功率 —」。

Android 主动模式下，在「搜索」点「用手机搜索」。勾选站点可选择整组任务，展开站点可单独勾选，点「全选」可选中所有支持手机搜索的任务。

点「开始搜索」后，App 只检查本次勾选的任务。含成人分类的日拍任务先核实 Yahoo 当前登录状态。搜索页的地址和结果必须符合任务条件，并能读出有效商品或确认站点明确显示为零结果。

检查通过的任务会依次自动提取第一页并同步，服务端按订阅规则筛选和去重，新商品显示在「最新发现」。需要登录或人工验证时，点对应任务的「打开网页」，处理后点「完成并复检」，通过复检的任务会自动同步。检查和提取共用手机上保存的站点网页会话。

在「搜索 → 同步回执」查看最近的同步结果，需要时可展开运行诊断。

站点标题显示当前账号在该站最近一次「手机搜索」的时间，展开站点后可查看各条任务的时间。服务端确认同步后记录时间，即使这次没有发现新商品。

用于处理登录和验证的内置网页默认在商品结果出现后应用宽屏布局。顶部的「宽屏」或「手机版」可在当前页面切换，并按站点记住。登录和验证沿用 WebView 的原生浏览器标识。

## 容器浏览器

已配置远程浏览器的帐号可在 Android App 的「设置 → 容器浏览器」操作自己的 Chromium。点 noVNC 侧栏键盘按钮输入网址或登录信息，在浏览器内完成站点要求的人工验证。关闭操作窗口后，可再次打开同一个容器浏览器。部署方法见[容器浏览器](../ops/remote-browser/README.md)。

## 实时推送

账号默认使用被动模式。App 直连谷子猎手服务器，实时更新「最新发现」，并保留离线期间采集到的新品、变价和售出记录。

在「设置」开启「系统通知」并允许通知，安卓前台服务就会在后台接收商品动态，并显示「正在后台接收商品动态」的常驻通知。点按商品通知进入「发现」。如果系统允许，手机重启解锁后会自动恢复接收。低电量或深度休眠时，通知可能延到网络恢复后送达。

TODO（切换至 FCM）在目标手机的网络能稳定连通 FCM 后，将后台通知改用 FCM，沿用「最新发现」和按账号去重，并复测后台与锁屏收件。

## 商品追踪

在「追踪」点「添加追踪」，粘贴商品详情链接，也可以从「发现」的商品卡片点「追踪」。支持 Mercari、Yahoo! 日拍、骏河屋和 Mandarake。清单按站点分组，组头显示商品数量，可以单独展开。展开后可查看状态、最近读到的价格和最后成功读取时间，也可以停止追踪。

首次成功读取会记住商品状态和价格。之后涨价、降价、售出或补货时会写入「最新发现」，并向已开启系统通知的 App 推送。缺货的商品也可以先加入，补货后再次缺货还会继续追踪。主动和被动模式都可以接收。骏河屋商品按同一个商品页的库存状态追踪，雅虎日拍跟踪拍品公开的「当前价」。

添加时可设置检查间隔，已追踪的商品可点「调整频率」。按整数分钟设置，最短 1 分钟。留空时雅虎日拍默认 2 分钟，其他站点默认 5 分钟。调整频率后会继续和上一次读到的价格比较。

## 开发

客户端采用 Expo、React Native 和 TypeScript。使用 `-init-db` 准备 Go 服务所需的表结构，并设置 `GOODS_HUNTER_MOBILE_CODE` 后启动开发服务。连接 USB 调试设备时可用 `adb reverse tcp:7001 tcp:7001`，在开发版 App 中填入 `http://127.0.0.1:7001`。Android 模拟器可用 `http://10.0.2.2:7001`。

```bash
npm ci
npm run typecheck
npm run android
```

## 更新与发布

在「设置 → 应用更新」点「检查更新」。发现新 APK 后点「在 App 内下载」，下载完成点「安装新版本」，由安卓确认覆盖安装。覆盖安装保留本机数据。首次安装的网页入口为自建服务的 `/api/mobile/updates/download`。

App 登录后每小时至多自动检查一次。发布者可在私有构建环境设置 `GOODS_HUNTER_UPDATES_ORIGIN` 启用签名热更新。登录地址与该 HTTPS 来源一致时，App 检查该来源的热更新。涉及原生依赖、权限或桌面图标的改动要发布新版 APK。

复用已有的 JDK、Android SDK 和 Gradle 缓存，在临时构建目录安装依赖。使用 `node node_modules/expo-updates/bin/cli.js runtimeversion:resolve --platform android --workflow managed` 取得指纹。设置 `GOODS_HUNTER_RUNTIME_VERSION` 为该指纹后执行 `npx expo prebuild --platform android --no-install`，将同一份 `mobile/.local/internal.keystore` 复制为 `android/app/debug.keystore`，然后在生成的 `android/` 中执行 `./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a`。

用 `node scripts/prepare-release.mjs apk <发布目录> <APK> <原生指纹> <说明>` 准备原生版本。自建签名热更新时，在构建副本中放入对应的公开证书 `updates-certificate.pem`。热更新沿用 APK 的原生指纹和 `GOODS_HUNTER_UPDATES_ORIGIN`，执行 `npx expo export --platform android`，再运行 `node scripts/prepare-release.mjs hot <发布目录> <导出目录> <原生指纹> <说明>`，以 `GOODS_HUNTER_UPDATES_KEY` 指定本地签名私钥。发布更新时先传内容哈希命名的文件，再原子替换对应清单或 `latest.json`。

正式 APK 和诊断包统一通过登录授权的应用内更新入口交付。发布后，在私有环境设置 `GOODS_HUNTER_MOBILE_ORIGIN` 和已获授权的 `GOODS_HUNTER_MOBILE_SESSION`，运行 `node scripts/verify-published-apk.mjs <发布目录>`。校验成功后再通知用户从 App 安装。

更新私钥、APK 签名和连接码保存在 `mobile/.local/`。Go 服务读取 `GOODS_HUNTER_MOBILE_ORIGIN`、`GOODS_HUNTER_MOBILE_CODE` 与 `GOODS_HUNTER_UPDATES_DIR`。更换连接码会使原有 App 会话和下载链接失效，网页会话可以继续使用。

面码小头像与桌面图标沿用 `I-Need-To-Be-A-Hongkonger` 的素材，放大镜用于首页和登录，齿轮用于应用更新，沙漏用于空列表。
