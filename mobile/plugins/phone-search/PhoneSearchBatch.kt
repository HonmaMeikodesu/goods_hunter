package com.honmameiko.goodshunter

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import java.util.UUID
import java.util.concurrent.TimeUnit

internal data class PhoneTask(val site: String, val id: String, val url: String, val requiresYahooLogin: Boolean)

internal data class PhoneCapture(
  val pageUrl: String, val items: JSONArray, val report: String, val detail: JSONObject? = null, val skipped: Int = 0,
)

internal fun validatePhoneSession(origin: String, token: String) {
  val uri = URI(origin)
  val local = uri.host in setOf("localhost", "127.0.0.1", "10.0.2.2")
  require(uri.host != null && uri.userInfo == null && uri.query == null && uri.fragment == null &&
    uri.path in setOf("", "/") && (uri.scheme == "https" || (BuildConfig.DEBUG && local && uri.scheme == "http")))
  require(token.matches(Regex("[a-zA-Z0-9_-]{43}")))
}

private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
  .retryOnConnectionFailure(false).callTimeout(15, TimeUnit.SECONDS).build()

// Only the random batch ID crosses Android's activity boundary. Credentials and page data stay in memory.
internal class PhoneSearchBatch(val tasks: List<PhoneTask>, origin: String, private val token: String) {
  val id = UUID.randomUUID().toString()
  val results = mutableListOf<WritableMap>()
  private val endpoint = origin.trimEnd('/') + "/api/mobile/phone-search"
  private val main = Handler(Looper.getMainLooper())
  private var upload: Call? = null
  var stop: (() -> Unit)? = null

  init {
    validatePhoneSession(origin, token)
  }

  fun cancelUpload() {
    upload?.cancel()
    upload = null
  }

  fun submit(capture: PhoneCapture, complete: (WritableMap) -> Unit) {
    val task = tasks[results.size]
    val body = JSONObject().put("taskId", task.id).put("site", task.site)
      .put("pageUrl", capture.pageUrl).put("items", capture.items)
    val request = Request.Builder().url(endpoint).header("Authorization", "Bearer $token")
      .header("Accept", "application/json")
      .post(body.toString().toRequestBody("application/json".toMediaType())).build()
    val call = client.newCall(request)
    upload = call
    call.enqueue(object : Callback {
      private fun deliver(result: WritableMap) {
        result.putString(DIAGNOSTIC_REPORT, capture.report)
        main.post {
          if (upload !== call) return@post
          upload = null
          complete(result)
        }
      }

      override fun onFailure(call: Call, e: IOException) = deliver(failure("服务连接失败，请检查网络后重试。"))

      override fun onResponse(call: Call, response: Response) {
        val result = try {
          response.use { readReceipt(it, capture) }
        } catch (_: Exception) {
          failure("无法读取同步回执，请稍后重试。")
        }
        deliver(result)
      }
    })
  }

  private fun readReceipt(response: Response, capture: PhoneCapture): WritableMap {
    if (response.code == 401) return outcome("expired")
    val reply = JSONObject(response.peekBody(64 * 1024L).string())
    val data = reply.optJSONObject("data")
    when (reply.optString("code")) {
      "040002" -> return failure("请更新谷子猎手服务端后再搜索。")
      "040004" -> return failure(reply.optString("msg").trim().ifEmpty { "手机搜索结果与当前任务的条件不匹配，请下拉刷新后重试。" })
      "030502", "030503" -> return failure("该定时任务已不可用，请下拉刷新。")
      "200" -> if (!response.isSuccessful) return failure("同步未完成，请稍后重试。")
      else -> return failure("同步未完成，请稍后重试。")
    }
    return outcome("done").apply {
      putInt("extracted", capture.items.length())
      if (capture.skipped > 0) putInt("skipped", capture.skipped)
      val found = data?.opt("found") as? Number
      if (found == null) putNull("found") else putDouble("found", found.toDouble())
      putDouble("receivedAt", System.currentTimeMillis().toDouble())
      val requestID = data?.optString("requestId").orEmpty().ifBlank { reply.optString("requestId") }
      putString("requestId", requestID.ifBlank { response.header("x-request-id").orEmpty() })
    }
  }

  companion object {
    // Accessed on the main thread by the module, check activity and service.
    var current: PhoneSearchBatch? = null
    fun outcome(status: String) = Arguments.createMap().apply { putString(SEARCH_STATUS, status) }
    private fun failure(detail: String) = outcome("failed").apply { putString("detail", detail) }
  }
}

internal const val BATCH_ID = "phoneSearchBatchId"
private const val BATCH_CHANNEL = "goods-hunter-phone-search"

// Keep the process hosting the batch WebView active while the user switches apps.
class PhoneSearchService : Service() {
  private var batch: PhoneSearchBatch? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val run = PhoneSearchBatch.current
    if (run == null || run.id != intent?.getStringExtra(BATCH_ID)) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    batch = run
    if (Build.VERSION.SDK_INT >= 26) {
      getSystemService(NotificationManager::class.java)?.createNotificationChannel(
        NotificationChannel(BATCH_CHANNEL, "手机搜索", NotificationManager.IMPORTANCE_LOW))
    }
    val status = NotificationCompat.Builder(this, BATCH_CHANNEL)
      .setSmallIcon(R.drawable.goods_hunter_alert).setOngoing(true).setContentTitle("谷子猎手")
      .setContentText("正在用手机搜索并同步 ${run.tasks.size} 项任务").build()
    try {
      startForeground(733, status)
    } catch (_: RuntimeException) {
      android.widget.Toast.makeText(this, "系统限制后台运行，请保持搜索页打开。", android.widget.Toast.LENGTH_LONG).show()
      stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    batch?.stop?.invoke()
    stopSelf(startId)
  }
}
