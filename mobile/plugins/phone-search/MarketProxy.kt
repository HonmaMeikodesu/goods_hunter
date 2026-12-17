package com.honmameiko.goodshunter

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import android.widget.FrameLayout
import android.widget.Toast
import android.widget.Button
import android.widget.LinearLayout
import android.content.Context
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.modules.network.OkHttpClientProvider
import java.net.ProxySelector
import java.net.SocketAddress
import java.io.IOException
import android.os.Handler
import android.os.Looper
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.Promise
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal object MarketProxy {
  private val storage = PrivateJsonFile("market-subscription", "goodsHunter.marketSubscription")
  private val worker = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .proxy(Proxy.NO_PROXY).callTimeout(20, TimeUnit.SECONDS).build()
  @Volatile private var core: Process? = null
  @Volatile private var port = -1
  private var overridden = false

  @Volatile private var service: String? = null
  private var configuredHost: String? = null
  private val clients = java.util.concurrent.CopyOnWriteArrayList<okhttp3.ConnectionPool>()

  fun setServiceHost(host: String) {
    val next = host.lowercase().trimEnd('.')
    if (next == service) return
    service = next
    worker.execute { if (port > 0) runCatching { configure(port) } }
  }

  // React Native uses this factory for both fetch and Fresco's image loader.
  fun install(app: Context) {
    val startup = CountDownLatch(1)
    val selector = object : ProxySelector() {
      override fun select(uri: URI): List<Proxy> {
        val host = uri.host ?: return listOf(Proxy.NO_PROXY)
        if (directHost(host, service) || uri.path.orEmpty().startsWith("/api/mobile/") && service == null)
          return listOf(Proxy.NO_PROXY)
        val current = port
        if (current == 0) return listOf(Proxy.NO_PROXY)
        // Never fall back to a direct connection while starting or after a proxy failure.
        return listOf(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", current.coerceAtLeast(1))))
      }
      override fun connectFailed(uri: URI, sa: SocketAddress, ioe: IOException) = Unit
    }
    OkHttpClientProvider.setOkHttpClientFactory {
      OkHttpClientProvider.createClientBuilder().proxySelector(selector).addInterceptor { chain ->
        val url = chain.request().url
        if (port < 0 && !directHost(url.host, service) && !url.encodedPath.startsWith("/api/mobile/")) {
          startup.await(10, TimeUnit.SECONDS)
          if (port < 0) throw IOException("Proxy unavailable")
        }
        chain.proceed(chain.request())
      }.build().also { clients.add(it.connectionPool) }
    }
    ready(app) { startup.countDown() }
  }

  fun openListing(context: Context, url: String, promise: Promise) {
    val address = Uri.parse(url)
    if (address.scheme !in listOf("http", "https") || address.host == null || address.userInfo != null) {
      promise.reject("listing", "链接无效")
      return
    }
    ready(context) { ok ->
      if (!ok) promise.reject("market_proxy", "代理未就绪")
      else try {
        context.startActivity(Intent(context, ListingActivity::class.java).setData(address)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        promise.resolve(true)
      } catch (_: Exception) { promise.reject("listing", "无法打开网页") }
    }
  }

  // Wait for Chromium to apply the same routing policy before navigating.
  private fun configure(localPort: Int) {
    if (localPort == 0 && !overridden) return
    val host = service
    val latch = CountDownLatch(1)
    var applied = false
    main.post {
      try {
        check(WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE))
        val controller = ProxyController.getInstance()
        val callback = Runnable { applied = true; latch.countDown() }
        if (localPort == 0) controller.clearProxyOverride({ it.run() }, callback)
        else {
          val builder = ProxyConfig.Builder().addProxyRule("http://127.0.0.1:$localPort")
          host?.let { builder.addBypassRule(it) }
          directDomains.forEach { builder.addBypassRule(it).addBypassRule("*.$it") }
          controller.setProxyOverride(builder.build(), { it.run() }, callback)
        }
      } catch (_: Exception) { latch.countDown() }
    }
    check(latch.await(5, TimeUnit.SECONDS) && applied)
    configuredHost = host
    overridden = localPort != 0
  }

  private fun start(context: Context, node: JSONObject) {
    val executable = File(context.applicationInfo.nativeLibraryDir, "libghxray.so")
    check(executable.canExecute())
    val loopback = InetAddress.getByName("127.0.0.1")
    val nextPort = ServerSocket(0, 1, loopback).use { it.localPort }
    val process = ProcessBuilder(executable.absolutePath, "run", "-format", "json", "-config", "stdin:")
      .redirectErrorStream(true).start()
    // Drain startup messages without logging subscription values.
    kotlin.concurrent.thread(isDaemon = true, name = "market-proxy-output") {
      runCatching { process.inputStream.use { stream ->
        val buffer = ByteArray(4096)
        while (stream.read(buffer) != -1) Unit
      } }
    }
    try {
      process.outputStream.bufferedWriter().use { it.write(xrayConfig(node, nextPort).toString()) }
      val started = (1..60).any {
        Thread.sleep(50)
        check(alive(process))
        runCatching { Socket(loopback, nextPort).close() }.isSuccess
      }
      check(started && alive(process))
      configure(nextPort)
    } catch (e: Exception) {
      process.destroy()
      throw e
    }
    core?.destroy()
    core = process
    port = nextPort
    clients.forEach { it.evictAll() }
  }

  private fun alive(process: Process?) = process != null && try {
    process.exitValue()
    false
  } catch (_: IllegalThreadStateException) { true }

  private fun stop() {
    configure(0)
    core?.destroy()
    core = null
    if (port != 0) clients.forEach { it.evictAll() }
    port = 0
  }

  private fun selected(data: JSONObject) = data.getJSONArray("nodes").getJSONObject(data.getInt("selected"))

  fun ready(context: Context, callback: (Boolean) -> Unit) {
    val app = context.applicationContext
    worker.execute {
      val ok = runCatching {
        val data = storage.read(app)
        if (data != null && data.getBoolean("enabled")) {
          if (!alive(core)) start(app, selected(data))
          else if (configuredHost != service) configure(port)
        } else stop()
      }.isSuccess
      main.post { callback(ok) }
    }
  }

  private fun download(url: String): JSONArray {
    val uri = URI(url)
    require(uri.scheme == "https" && uri.host != null && uri.userInfo == null && uri.fragment == null && url.length <= 4096)
    val request = Request.Builder().url(url).header("User-Agent", "v2rayN").build()
    return http.newCall(request).execute().use { response ->
      check(response.isSuccessful)
      val source = requireNotNull(response.body).source()
      require(!source.request(2 * 1024 * 1024L + 1))
      parseSubscription(source.readUtf8())
    }
  }

  private fun testConnection(): Long {
    val test = http.newBuilder().connectionPool(okhttp3.ConnectionPool()).proxy(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", port))).build()
    val start = System.nanoTime()
    test.newCall(Request.Builder().url("https://jp.mercari.com/").head().build()).execute().use {
      check(it.handshake != null)
    }
    return (System.nanoTime() - start) / 1_000_000
  }

  // The React UI receives only labels, selection and test results.
  fun edit(context: Context, command: String, argument: String, promise: Promise) {
    worker.execute {
      try {
        var data = if (command == "delete") null else storage.read(context)
        var delay: Long? = null
        when (command) {
          "read" -> Unit
          "delete" -> { stop(); storage.delete(context) }
          "import", "refresh" -> {
            val url = if (command == "import") argument.trim() else requireNotNull(data).getString("url")
            val nodes = download(url)
            val previous = data?.let(::selected)
            val index = (0 until nodes.length()).firstOrNull {
              val node = nodes.getJSONObject(it)
              previous != null && node.getString("name") == previous.getString("name") &&
                node.getString("protocol") == previous.getString("protocol")
            }
            if (command == "refresh" && data?.optBoolean("enabled") == true && index == null) {
              promise.reject("node_missing", "订阅中已没有当前节点。保留了原设置，请重新导入并选择节点。")
              return@execute
            }
            data = JSONObject().put("url", url).put("nodes", nodes).put("selected", index ?: 0)
              .put("enabled", data?.optBoolean("enabled") == true)
          }
          "select" -> {
            requireNotNull(data).put("selected", argument.toInt())
            selected(data)
          }
          "enable" -> requireNotNull(data).put("enabled", argument == "true")
          "test" -> {
            val node = selected(requireNotNull(data))
            check(data.getBoolean("enabled"))
            if (!alive(core)) start(context, node)
            delay = testConnection()
          }
          else -> error("unknown command")
        }
        if (data != null && command != "read" && command != "test") {
          if (data.getBoolean("enabled")) start(context, selected(data)) else stop()
          storage.write(context, data)
        }
        val names = JSONArray()
        val nodes = data?.getJSONArray("nodes")
        if (nodes != null) for (i in 0 until nodes.length()) {
          val node = nodes.getJSONObject(i)
          names.put(node.getString("name") + " · " + node.getString("protocol"))
        }
        promise.resolve(JSONObject().put("nodes", names).put("selected", data?.optInt("selected") ?: 0)
          .put("enabled", data?.optBoolean("enabled") == true).put("delay", delay).toString())
      } catch (_: Exception) {
        val reason = when (command) {
          "import", "refresh" -> "订阅下载或解析失败，请检查 HTTPS 链接和节点格式。"
          "test" -> "节点无法连接 Mercari，请更换节点。"
          else -> "代理设置失败，请检查 Android 系统 WebView 和设备架构。"
        }
        promise.reject("market_proxy", reason)
      }
    }
  }
}

// Product pages share the same WebView cookies and proxy as searches, without
// exposing a JavaScript bridge or launching another app on navigation.
class ListingActivity : Activity() {
  private lateinit var browser: WebView
  private var check: PageCheck? = null
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val target = intent.data ?: return finish()
    val repair = if (target.scheme == "goods-hunter") {
      CollectionAlerts.repair(this, target.lastPathSegment.orEmpty()) ?: return finish()
    } else null
    val address = if (repair == null) target.toString() else {
      val url = repair.getString("url")
      val site = PhoneSite.valueOf(repair.getString("site"))
      when {
        site == PhoneSite.YAHOO && repair.getString("reason") == "login" -> yahooSignInURL(url)
        repair.optBoolean("detail") -> url
        else -> phoneTaskPage(site, url)
      }
    }
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(getColor(R.color.goods_hunter_surface))
    }
    ViewCompat.setOnApplyWindowInsetsListener(panel) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    val actions = LinearLayout(this)
    panel.addView(actions)
    actions.addView(Button(this).apply { text = "关闭网页"; setOnClickListener { finish() } })
    val content = FrameLayout(this)
    if (repair != null) actions.addView(Button(this).apply {
      text = "完成并复检"
      setOnClickListener {
        if (check != null) return@setOnClickListener
        CookieManager.getInstance().flush()
        val site = PhoneSite.valueOf(repair.getString("site"))
        val url = repair.getString("url")
        val detail = repair.optBoolean("detail")
        isEnabled = false
        text = "复检中…"
        val script = assets.open(if (detail) "detail-result.js" else "search-results.js").bufferedReader().use { it.readText().trim() }
        check = PageCheck(content, script, site, url, repair.optBoolean(REQUIRE_YAHOO_LOGIN),
          extract = false, detail = detail) { status, _ ->
          if (isFinishing || isDestroyed) return@PageCheck
          check = null
          isEnabled = true
          text = "完成并复检"
          if (status == "ready") {
            CollectionAlerts.resolved(this@ListingActivity, site, url)
            Toast.makeText(context, "复检通过，后续定时任务将继续采集", Toast.LENGTH_SHORT).show()
            finish()
          } else {
            Toast.makeText(context, "复检未通过，请确认已完成登录或验证后重试", Toast.LENGTH_LONG).show()
          }
        }
        check?.start()
      }
    })
    browser = WebView(this).apply {
      configurePhoneSearchSettings()
      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
          request.url.scheme !in listOf("https", "http") || request.url.userInfo != null
      }
    }
    content.addView(browser, FrameLayout.LayoutParams(-1, -1))
    panel.addView(content, LinearLayout.LayoutParams(-1, 0, 1f))
    setContentView(panel)
    MarketProxy.ready(this) { ok ->
      if (isDestroyed || isFinishing) return@ready
      if (ok) browser.loadUrl(address) else {
        Toast.makeText(this, "代理未就绪，请检查手机代理设置", Toast.LENGTH_LONG).show()
        finish()
      }
    }
  }
  @Deprecated("Android back navigation")
  override fun onBackPressed() {
    if (browser.canGoBack()) browser.goBack() else finish()
  }
  override fun onPause() {
    super.onPause()
    if (::browser.isInitialized) CookieManager.getInstance().flush()
  }

  override fun onDestroy() {
    check?.dispose()
    if (::browser.isInitialized) {
      (browser.parent as? FrameLayout)?.removeView(browser)
      browser.destroy()
    }
    super.onDestroy()
  }
}
