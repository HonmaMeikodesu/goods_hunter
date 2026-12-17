package com.honmameiko.goodshunter

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.widget.FrameLayout
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

private const val CHANNEL = "goods-hunter-scheduled"
private const val NOTIFICATION = 734
private data class Session(val server: String, val token: String)
private data class Work(val data: JSONObject, val received: Long = SystemClock.elapsedRealtime())

class ScheduledSearchService : Service() {
  companion object {
    // Never put the login token into an Intent, notification or log.
    private var requested: Session? = null

    fun setEnabled(context: Context, server: String, token: String, enabled: Boolean) {
      val intent = Intent(context, ScheduledSearchService::class.java)
      if (!enabled) {
        CollectionAlerts.clear(context, "phone/")
        if (requested == null) return
        requested = null
        context.stopService(intent)
        return
      }
      validatePhoneSession(server, token)
      val next = Session(server, token)
      if (requested == next) return
      requested = next
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (error: RuntimeException) {
        requested = null
        throw error
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .retryOnConnectionFailure(false).readTimeout(28, TimeUnit.SECONDS).callTimeout(35, TimeUnit.SECONDS).build()
  private var session: Session? = null
  private var check: PageCheck? = null
  private var starting = false
  private var waitingMessage = "已连接，等待定时任务"
  private val pending = ArrayDeque<Work>()
  private val searchScript by lazy { assets.open("search-results.js").bufferedReader().use { it.readText().trim() } }
  private val detailScript by lazy { assets.open("detail-result.js").bufferedReader().use { it.readText().trim() } }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun notification(text: String) = NotificationCompat.Builder(this, CHANNEL)
    .setSmallIcon(R.drawable.goods_hunter_alert).setOngoing(true).setOnlyAlertOnce(true)
    .setContentTitle("谷子猎手 · 手机定时采集").setContentText(text)
    .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)).build()

  private fun status(text: String) {
    getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION, notification(text))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val next = requested
    if (next == null) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (next === session) return START_NOT_STICKY
    if (Build.VERSION.SDK_INT >= 26) getSystemService(NotificationManager::class.java)?.createNotificationChannel(
      NotificationChannel(CHANNEL, "手机定时采集", NotificationManager.IMPORTANCE_LOW))
    try {
      startForeground(NOTIFICATION, notification("正在连接服务端"))
    } catch (_: RuntimeException) {
      requested = null
      stopSelf(startId)
      return START_NOT_STICKY
    }
    reset()
    session = next
    waitingMessage = "已连接，等待定时任务"
    status(waitingMessage)
    poll(next)
    return START_NOT_STICKY
  }

  private fun active(s: Session) = session === s && requested === s

  private fun request(s: Session, route: String, body: JSONObject, done: (JSONObject?) -> Unit) {
    val request = Request.Builder().url(s.server.trimEnd('/') + "/api/mobile/" + route)
      .header("Authorization", "Bearer " + s.token)
      .post(body.toString().toRequestBody("application/json".toMediaType())).build()
    http.newCall(request).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        main.post { if (active(s)) done(null) }
      }

      override fun onResponse(call: Call, response: Response) {
        val code = response.code
        val json = runCatching { response.use { JSONObject(it.peekBody(65536).string()) } }.getOrNull()
        main.post {
          if (!active(s)) return@post
          if (code == 401) {
            reportExpiredLogin(this@ScheduledSearchService, s.server, s.token)
            stopSelf()
            return@post
          }
          done(json?.takeIf { code == 200 && it.optString("code") == "200" })
        }
      }
    })
  }

  // Poll independently of page rendering so jobs due at the same minute can
  // be delivered together. Only one marketplace WebView runs at a time.
  private fun poll(s: Session) {
    if (!active(s)) return
    request(s, "phone-work", JSONObject()) { reply ->
      val work = reply?.optJSONObject("data")
      if (work == null) {
        status("连接中断，正在重试")
        main.postDelayed({ poll(s) }, 5000)
      } else if (!work.optBoolean("enabled")) {
        CollectionAlerts.clear(this, "phone/")
        stopSelf()
      } else {
        if (work.has("runId")) {
          if (pending.size >= 32) submit(s, work, "busy", null)
          else pending.addLast(Work(work))
        }
        poll(s)
        next(s)
      }
    }
  }

  private fun next(s: Session) {
    if (!active(s) || starting || check != null) return
    val entry = pending.removeFirstOrNull()
    if (entry == null) {
      status(waitingMessage)
      return
    }
    val work = entry.data
    val detail = work.optBoolean("detail")
    val url = work.optString("url")
    val site = phoneSiteNamed(work.optString("site"))
    val address = Uri.parse(url)
    val valid = if (!detail) phoneSite(url) == site else site != null && site.allowedPage(address) &&
      address.host == site.searchHost && when (site) {
        PhoneSite.YAHOO -> address.path?.startsWith("/jp/auction/") == true
        PhoneSite.MERCARI -> address.path?.startsWith("/item/") == true
        PhoneSite.SURUGAYA -> address.path?.startsWith("/product/detail/") == true
        PhoneSite.MANDARAKE -> address.path == "/order/detailPage/item" && address.getQueryParameter("itemCode") != null
        else -> false
      }
    if (site == null || !valid || SystemClock.elapsedRealtime() - entry.received > 75000) {
      submit(s, work, "invalid-url", null)
      next(s)
      return
    }
    starting = true
    status("正在采集 " + site.displayName)
    MarketProxy.ready(this) { ready ->
      if (!active(s)) return@ready
      starting = false
      fun finish(reason: String, capture: PhoneCapture?) {
        if (!active(s)) return
        check = null
        if (capture != null) CollectionAlerts.resolved(this, site, url)
        else reportPhoneBlock(this, s.server, s.token, site, work, reason)
        submit(s, work, reason, capture)
        next(s)
      }
      if (!ready) return@ready finish("proxy-error", null)
      try {
        val container = FrameLayout(this)
        val metrics = resources.displayMetrics
        val width = metrics.widthPixels.coerceAtLeast(1)
        val height = metrics.heightPixels.coerceAtLeast(1)
        container.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        container.layout(0, 0, width, height)
        check = PageCheck(container, if (detail) detailScript else searchScript, site, url,
          work.optBoolean(REQUIRE_YAHOO_LOGIN), extract = true, detail = detail, complete = ::finish)
        check?.start()
      } catch (_: RuntimeException) {
        check?.dispose()
        finish("network-error", null)
      }
    }
  }

  private fun submit(s: Session, work: JSONObject, reason: String, capture: PhoneCapture?) {
    val body = JSONObject().put("runId", work.optString("runId"))
    if (capture == null) body.put("failure", reason)
    else {
      body.put("pageUrl", capture.pageUrl)
      if (capture.detail != null) body.put("detail", capture.detail) else body.put("items", capture.items)
    }
    request(s, "phone-result", body) { reply ->
      waitingMessage = when {
        reply == null -> "同步失败，等待下一轮"
        reason == "login" || reason == "verification" -> "请打开手机搜索，完成登录或验证"
        reason == "proxy-error" -> "代理启动失败，请检查手机代理设置"
        capture == null -> "本次未读到有效结果，等待下一轮"
        else -> "已同步，等待下一次任务"
      }
      if (check == null && !starting) status(waitingMessage)
    }
  }

  private fun reset() {
    session = null
    http.dispatcher.cancelAll()
    main.removeCallbacksAndMessages(null)
    check?.dispose()
    check = null
    starting = false
    pending.clear()
  }

  override fun onTimeout(startId: Int, fgsType: Int) { stopSelf(startId) }

  override fun onDestroy() {
    if (requested === session) requested = null
    reset()
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}
