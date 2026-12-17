package com.honmameiko.goodshunter

import android.content.Context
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
  private var core: Process? = null
  private var port = 0
  private var overridden = false

  // WebView proxy settings apply to all WebViews. Use an explicit domain list,
  // wait for Chromium's acknowledgement and never add a DIRECT fallback.
  private fun configure(localPort: Int) {
    if (localPort == 0 && !overridden) return
    val latch = CountDownLatch(1)
    var applied = false
    main.post {
      try {
        check(WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) &&
          WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS))
        val controller = ProxyController.getInstance()
        val callback = Runnable { applied = true; latch.countDown() }
        if (localPort == 0) controller.clearProxyOverride({ it.run() }, callback)
        else {
          val builder = ProxyConfig.Builder().addProxyRule("http://127.0.0.1:$localPort").setReverseBypassEnabled(true)
          marketDomains.forEach { builder.addBypassRule(it).addBypassRule("*.$it") }
          controller.setProxyOverride(builder.build(), { it.run() }, callback)
        }
      } catch (_: Exception) { latch.countDown() }
    }
    check(latch.await(5, TimeUnit.SECONDS) && applied)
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
  }

  private fun alive(process: Process?) = process != null && try {
    process.exitValue()
    false
  } catch (_: IllegalThreadStateException) { true }

  private fun stop() {
    configure(0)
    core?.destroy()
    core = null
  }

  private fun selected(data: JSONObject) = data.getJSONArray("nodes").getJSONObject(data.getInt("selected"))

  fun ready(context: Context, callback: (Boolean) -> Unit) {
    val app = context.applicationContext
    worker.execute {
      val ok = runCatching {
        val data = storage.read(app)
        if (data != null && data.getBoolean("enabled")) {
          if (!alive(core)) start(app, selected(data))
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
