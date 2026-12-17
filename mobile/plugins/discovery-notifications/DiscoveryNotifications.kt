package com.honmameiko.goodshunter

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.ViewManager
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val SERVICE_CHANNEL = "goods-hunter-discovery-service"
private const val ALERT_CHANNEL = "goods-hunter-discoveries"
private const val SERVICE_NOTIFICATION = 731
private const val PRODUCT_NOTIFICATION = 732

internal data class DiscoveryAlert(val title: String, val name: String, val expanded: String)

private val lineBreaks = Regex("""[\s\p{Z}\p{Cc}]+""")

private fun JSONObject.alertLine(key: String, limit: Int): String {
  val line = optString(key).replace(lineBreaks, " ").trim()
  return if (line.codePointCount(0, line.length) <= limit) line else line.substring(0, line.offsetByCodePoints(0, limit)) + "…"
}

private fun JSONObject.discoveryAlert(legacy: Boolean = false): DiscoveryAlert {
  val site = alertLine("site", 40)
  val source = when (site) {
    "Surugaya" -> "骏河屋"
    "Xianyu" -> "闲鱼"
    "Yahoo" -> "Yahoo! オークション"
    "YahooFleamarket" -> "Yahoo! フリマ"
    else -> site.ifBlank { "谷子猎手" }
  }
  val event = when (optString("availabilityChange")) {
    "restocked" -> if (site == "Yahoo") "恢复竞拍" else "补货"
    "sold_out" -> when (site) {
      "Surugaya" -> "缺货"
      "Yahoo" -> "竞拍结束"
      else -> "售出"
    }
    else -> when {
      legacy || optBoolean("priceChange") -> "价格变动"
      optBoolean("listingUpdate") -> "商品动态"
      else -> "新发现"
    }
  }
  val name = alertLine("name", 200).ifBlank { "未命名商品" }
  val price = alertLine("price", 120)
  return DiscoveryAlert("$source · $event", name, if (price.isEmpty()) name else "$name\n$price")
}

internal fun discoveryAlerts(data: JSONObject): List<DiscoveryAlert> {
  val count = data.getInt("alerts")
  if (count <= 0) return emptyList()
  val previews = data.optJSONArray("previews")
  val alerts = buildList {
    if (previews != null) {
      for (i in 0 until minOf(count, previews.length(), 5)) {
        previews.optJSONObject(i)?.let { add(it.discoveryAlert()) }
      }
    }
    if (isEmpty()) data.optJSONObject("trackingChange")?.let { add(it.discoveryAlert(legacy = true)) }
  }
  if (alerts.isNotEmpty()) return alerts
  // Servers predating product previews only report a count for new listings.
  val body = "收到 ${count} 条商品动态"
  return listOf(DiscoveryAlert("谷子猎手 · 商品动态", body, body))
}

private data class DiscoverySession(val origin: String, val token: String, val cursor: String? = null) {
  fun matches(other: DiscoverySession) = origin == other.origin && token == other.token
}

internal class PrivateJsonFile(private val name: String, private val alias: String) {
  private val CIPHER = "AES/GCM/NoPadding"
  private val IV_BYTES = 12

  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, name))

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val current = store.getKey(alias, null) as? SecretKey
    if (current != null) return current
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
    }.generateKey()
  }

  fun delete(context: Context) = file(context).delete()

  fun read(context: Context): JSONObject? {
    val encrypted = try {
      file(context).readFully()
    } catch (_: java.io.FileNotFoundException) {
      return null
    }
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, encrypted, 0, IV_BYTES))
    return JSONObject(String(cipher.doFinal(encrypted, IV_BYTES, encrypted.size - IV_BYTES), Charsets.UTF_8))
  }

  fun write(context: Context, json: JSONObject) {
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    check(cipher.iv.size == IV_BYTES)
    val data = cipher.iv + cipher.doFinal(json.toString().toByteArray(Charsets.UTF_8))
    val file = file(context)
    val output = file.startWrite()
    try {
      output.write(data)
      file.finishWrite(output)
    } catch (failure: Exception) {
      file.failWrite(output)
      throw failure
    }
  }
}

internal fun reportPhoneBlock(context: Context, origin: String, token: String, site: PhoneSite, work: JSONObject, reason: String) {
  if (reason == "login" || reason == "verification") {
    DiscoverySessionStore.withSession(context, DiscoverySession(origin, token)) {
      CollectionAlerts.blocked(context, site, work, reason)
    }
  }
}

internal fun reportExpiredLogin(context: Context, origin: String, token: String) {
  val current = DiscoverySession(origin, token)
  DiscoverySessionStore.withSession(context, current) {
    DiscoverySessionStore.clear(context, current)
    CollectionAlerts.expired(context)
  }
}

private object DiscoverySessionStore {
  private val storage = PrivateJsonFile("discovery-session", "goodsHunter.discoveryNotifications")

  @Synchronized fun read(context: Context): DiscoverySession? = runCatching {
    val json = storage.read(context) ?: return null
    DiscoverySession(json.getString("origin"), json.getString("token"), json.optString("cursor").ifEmpty { null })
  }.getOrNull()

  private fun write(context: Context, session: DiscoverySession) {
    storage.write(context, JSONObject().put("origin", session.origin).put("token", session.token).put("cursor", session.cursor))
  }

  @Synchronized fun enable(context: Context, session: DiscoverySession) {
    CollectionAlerts.signedIn(context)
    if (read(context)?.matches(session) != true) {
      CollectionAlerts.clear(context)
      write(context, session)
    }
  }

  @Synchronized fun withSession(context: Context, session: DiscoverySession, action: () -> Unit) {
    if (read(context)?.matches(session) == true) action()
  }

  @Synchronized fun advance(context: Context, session: DiscoverySession, cursor: String, notify: () -> Unit): Boolean {
    val current = read(context) ?: return false
    if (!current.matches(session)) return false
    if (current.cursor != cursor) {
      notify()
      write(context, current.copy(cursor = cursor))
    }
    return true
  }

  @Synchronized fun clear(context: Context, session: DiscoverySession? = null) {
    if (session == null || read(context)?.matches(session) == true) {
      storage.delete(context)
      CollectionAlerts.clear(context)
    }
  }
}

private fun manager(context: Context) = checkNotNull(context.getSystemService(NotificationManager::class.java))

private fun canNotify(context: Context): Boolean {
  val manager = manager(context)
  return manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
    manager.getNotificationChannel(ALERT_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE ||
    manager.getNotificationChannel(COLLECTION_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
}

private fun serviceIntent(context: Context) = Intent(context, DiscoveryNotificationService::class.java)

private fun startNotifications(context: Context) {
  if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(serviceIntent(context))
  else context.startService(serviceIntent(context))
}

class DiscoveryNotificationBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    if (DiscoverySessionStore.read(context) != null && canNotify(context)) {
      // Some devices allow the service to restart only on the next App launch.
      runCatching { startNotifications(context) }
    }
  }
}

class DiscoveryNotificationService : Service() {
  private var receiver: DiscoveryReceiver? = null
  private val main = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val saved = DiscoverySessionStore.read(this)
    if (saved == null || !canNotify(this)) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (Build.VERSION.SDK_INT >= 26) {
      manager(this).createNotificationChannels(listOf(
        NotificationChannel(SERVICE_CHANNEL, "后台接收", NotificationManager.IMPORTANCE_LOW),
        NotificationChannel(ALERT_CHANNEL, "商品动态", NotificationManager.IMPORTANCE_HIGH),
        NotificationChannel(COLLECTION_CHANNEL, "采集与登录提醒", NotificationManager.IMPORTANCE_HIGH),
      ))
    }
    val status = notification(SERVICE_CHANNEL, "谷子猎手", "正在后台接收商品动态").setOngoing(true).build()
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(SERVICE_NOTIFICATION, status, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      startForeground(SERVICE_NOTIFICATION, status)
    }
    val current = receiver
    if (current == null || !current.session.matches(saved) || !current.thread.isAlive) {
      current?.stop()
      val next = DiscoveryReceiver(saved)
      receiver = next
      next.thread.start()
    }
    return START_STICKY
  }

  override fun onDestroy() {
    receiver?.stop()
    receiver = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  @Suppress("DEPRECATION")
  private fun notification(channel: String, title: String, body: String): Notification.Builder {
    val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (channel == ALERT_CHANNEL) {
      open.setAction(Intent.ACTION_VIEW).setData(Uri.parse("goods-hunter://discoveries"))
    }
    val pending = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, channel) else Notification.Builder(this).apply {
      setPriority(if (channel == ALERT_CHANNEL) Notification.PRIORITY_HIGH else Notification.PRIORITY_LOW)
      if (channel == ALERT_CHANNEL) setDefaults(Notification.DEFAULT_SOUND)
    }
    return builder.setSmallIcon(R.drawable.goods_hunter_alert).setContentTitle(title).setContentText(body)
      .setContentIntent(pending).setVisibility(Notification.VISIBILITY_PRIVATE)
  }

  @Suppress("DEPRECATION")
  private fun postAlerts(update: Update) {
    val notifications = manager(this)
    val group = "discovery-${update.cursor}"
    val grouped = update.alerts.size > 1
    val remaining = update.total - update.alerts.size
    update.alerts.forEachIndexed { index, alert ->
      val builder = notification(ALERT_CHANNEL, alert.title, alert.name)
        .setStyle(Notification.BigTextStyle().bigText(alert.expanded))
        .setAutoCancel(true).setOnlyAlertOnce(true)
      if (index == 0 && remaining > 0) builder.setSubText("共 ${update.total} 条动态")
      if (grouped) {
        builder.setGroup(group).setSortKey(index.toString())
        if (Build.VERSION.SDK_INT >= 26) builder.setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
        else builder.setDefaults(0).setPriority(Notification.PRIORITY_DEFAULT)
      }
      notifications.notify(if (grouped) "$group-$index" else group, PRODUCT_NOTIFICATION, builder.build())
    }
    if (!grouped) return
    val first = update.alerts.first()
    val summary = notification(ALERT_CHANNEL, first.title, first.name)
      .setGroup(group).setGroupSummary(true).setNumber(update.total).setSubText("共 ${update.total} 条动态")
      .setAutoCancel(true).setOnlyAlertOnce(true)
    notifications.notify(group, PRODUCT_NOTIFICATION, summary.build())
  }

  private data class Update(val cursor: String, val total: Int, val alerts: List<DiscoveryAlert>, val issues: JSONObject?)
  private class ExpiredSession : IOException()

  private inner class DiscoveryReceiver(val session: DiscoverySession) : Runnable {
    val thread = Thread(this, "goods-hunter-discoveries")
    @Volatile private var stopped = false
    @Volatile private var connection: HttpURLConnection? = null

    fun stop() {
      stopped = true
      connection?.disconnect()
      thread.interrupt()
    }

    private fun stopService() {
      main.post { if (receiver === this) stopSelf() }
    }

    override fun run() {
      val context = this@DiscoveryNotificationService
      var cursor = session.cursor
      var delay = 1_000L
      while (!stopped) {
        try {
          val update = poll(cursor)
          if (stopped) return
          if (!canNotify(context)) {
            stopService()
            return
          }
          DiscoverySessionStore.withSession(context, session) { CollectionAlerts.sync(context, update.issues) }
          if (update.cursor != cursor) {
            val saved = DiscoverySessionStore.advance(context, session, update.cursor) {
              if (cursor != null && update.alerts.isNotEmpty()) postAlerts(update)
            }
            if (!saved) return
          }
          cursor = update.cursor
          delay = 1_000L
        } catch (_: ExpiredSession) {
          if (!stopped) reportExpiredLogin(context, session.origin, session.token)
          stopService()
          return
        } catch (_: Exception) {
          if (stopped) return
          try { Thread.sleep(delay) } catch (_: InterruptedException) { return }
          delay = (delay * 2).coerceAtMost(30_000L)
        }
      }
    }

    private fun poll(cursor: String?): Update {
      val query = cursor?.let { "?after=$it" }.orEmpty()
      val request = URL("${session.origin}/api/mobile/discoveries$query").openConnection() as HttpURLConnection
      connection = request
      try {
        if (stopped) throw InterruptedException()
        request.instanceFollowRedirects = false
        request.connectTimeout = 10_000
        request.readTimeout = 30_000
        request.setRequestProperty("Accept", "application/json")
        request.setRequestProperty("Authorization", "Bearer ${session.token}")
        when (request.responseCode) {
          401 -> throw ExpiredSession()
          200 -> Unit
          else -> throw IOException("Discovery request failed")
        }
        val reply = request.inputStream.bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }
        check(reply.getString("code") == "200")
        val data = reply.getJSONObject("data")
        val next = data.getString("cursor")
        check(next.matches(Regex("[0-9]{1,20}")))
        return Update(next, data.getInt("alerts"), discoveryAlerts(data), data.optJSONObject("collectionIssues"))
      } finally {
        request.disconnect()
        connection = null
      }
    }
  }
}

@ReactModule(name = "GoodsHunterDiscoveryNotifications")
class DiscoveryNotificationModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "GoodsHunterDiscoveryNotifications"

  @ReactMethod fun start(origin: String, token: String, promise: Promise) {
    try {
      val address = URI(origin)
      val local = address.host in setOf("localhost", "127.0.0.1", "10.0.2.2")
      require(address.host != null && address.userInfo == null && address.query == null && address.fragment == null &&
        address.path in setOf("", "/") && (address.scheme == "https" || (BuildConfig.DEBUG && local && address.scheme == "http")))
      require(token.matches(Regex("[a-zA-Z0-9_-]{43}")))
      if (!canNotify(context)) {
        promise.reject("notifications_permission", "请在系统设置中允许谷子猎手发送通知。")
        return
      }
      val session = DiscoverySession(origin.trimEnd('/'), token)
      DiscoverySessionStore.enable(context, session)
      try { startNotifications(context) } catch (failure: RuntimeException) {
        DiscoverySessionStore.clear(context, session)
        throw failure
      }
      promise.resolve(null)
    } catch (_: Exception) {
      promise.reject("notifications_start_failed", "暂时无法开启后台通知，请在 App 内重试。")
    }
  }

  @ReactMethod fun resume(origin: String, token: String, promise: Promise) {
    val enabled = DiscoverySessionStore.read(context)?.matches(DiscoverySession(origin, token)) == true && canNotify(context)
    val running = enabled && runCatching { startNotifications(context) }.isSuccess
    promise.resolve(running)
  }

  @ReactMethod fun stop(promise: Promise) {
    DiscoverySessionStore.clear(context)
    context.stopService(serviceIntent(context))
    val manager = manager(context)
    manager.activeNotifications.filter { it.id == PRODUCT_NOTIFICATION && it.tag?.startsWith("discovery-") == true }
      .forEach { manager.cancel(it.tag, it.id) }
    promise.resolve(null)
  }
}

class DiscoveryNotificationPackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(DiscoveryNotificationModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
