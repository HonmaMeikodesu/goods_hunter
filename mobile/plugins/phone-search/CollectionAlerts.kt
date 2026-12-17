package com.honmameiko.goodshunter

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.UUID

internal const val COLLECTION_CHANNEL = "goods-hunter-collection-alerts"
private const val ALERT = 735
private const val LOGIN = 736
private const val REPEAT = 6 * 60 * 60 * 1000L

internal fun phoneSiteNamed(name: String) = PhoneSite.entries.firstOrNull { it.name.replace("_", "").equals(name, true) }

// Keep search terms in encrypted storage. Pending intents carry only an opaque issue ID.
internal object CollectionAlerts {
  private val storage = PrivateJsonFile("collection-alerts", "goodsHunter.collectionAlerts")
  private var cache: JSONObject? = null

  private fun issues(ctx: Context) = cache ?: (runCatching { storage.read(ctx) }.getOrNull() ?: JSONObject()).also { cache = it }
  private fun save(ctx: Context) {
    val data = issues(ctx)
    runCatching { if (data.length() == 0) storage.delete(ctx) else storage.write(ctx, data) }
  }

  private fun post(ctx: Context, tag: String?, id: Int, title: String, body: String, action: String, intent: Intent): Boolean {
    val manager = ctx.getSystemService(NotificationManager::class.java) ?: return false
    if (!manager.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(COLLECTION_CHANNEL, "采集与登录提醒", NotificationManager.IMPORTANCE_HIGH))
      if (manager.getNotificationChannel(COLLECTION_CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false
    }
    val pending = PendingIntent.getActivity(ctx, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val notification = NotificationCompat.Builder(ctx, COLLECTION_CHANNEL)
      .setSmallIcon(R.drawable.goods_hunter_alert).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPriority(NotificationCompat.PRIORITY_HIGH).setContentTitle(title).setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body)).setContentIntent(pending)
      .addAction(0, action, pending).setAutoCancel(id == LOGIN).build()
    return runCatching { manager.notify(tag, id, notification) }.isSuccess
  }

  private fun app(ctx: Context, route: String) = Intent(ctx, MainActivity::class.java)
    .setAction(Intent.ACTION_VIEW).setData(Uri.parse("goods-hunter://$route"))
    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

  fun signedIn(ctx: Context) {
    ctx.getSystemService(NotificationManager::class.java)?.cancel(LOGIN)
  }

  @Synchronized fun expired(ctx: Context) {
    post(ctx, null, LOGIN, "谷子猎手 · 请重新登录", "登录已失效，后台接收已停止。请登录后重新开启系统通知。", "重新登录", app(ctx, "login"))
  }

  @Synchronized fun clear(ctx: Context, prefix: String = "") {
    val keys = issues(ctx).keys().asSequence().filter { it.startsWith(prefix) }.toList()
    for (key in keys) cancel(ctx, key)
    if (keys.isNotEmpty()) save(ctx)
  }

  private fun cancel(ctx: Context, key: String) {
    ctx.getSystemService(NotificationManager::class.java)?.cancel(key, ALERT)
    issues(ctx).remove(key)
  }

  @Synchronized fun repair(ctx: Context, id: String): JSONObject? {
    val data = issues(ctx)
    return data.keys().asSequence().filter { it.startsWith("phone/") }.map { data.getJSONObject(it) }
      .firstOrNull { it.optString("id") == id }
  }

  @Synchronized fun resolved(ctx: Context, site: PhoneSite, url: String) {
    val key = "phone/${site.name}"
    if (issues(ctx).optJSONObject(key)?.optString("url") == url) {
      cancel(ctx, key)
      save(ctx)
    }
  }

  @Synchronized fun blocked(ctx: Context, site: PhoneSite, work: JSONObject, reason: String) {
    if (reason != "login" && reason != "verification") return
    val key = "phone/${site.name}"
    val previous = issues(ctx).optJSONObject(key)
    if (previous == null || previous.optString("url") == work.optString("url") && previous.optString("reason") != reason) {
      val issue = JSONObject().put("site", site.name).put("id", previous?.getString("id") ?: UUID.randomUUID().toString())
        .put("reason", reason).put("url", work.getString("url")).put("detail", work.optBoolean("detail"))
        .put(REQUIRE_YAHOO_LOGIN, work.optBoolean(REQUIRE_YAHOO_LOGIN))
      if (previous != null) issue.put("sent", previous.optLong("sent"))
      issues(ctx).put(key, issue)
      save(ctx)
    }
    remind(ctx)
  }

  // Reconcile on every successful long poll, even when there are no new products.
  @Synchronized fun sync(ctx: Context, remote: JSONObject?) {
    if (remote != null) for (site in PhoneSite.entries) {
      val key = "container/${site.name}"
      val reason = remote.optString(site.name.replace("_", "").lowercase())
      val previous = issues(ctx).optJSONObject(key)
      if (reason != "login" && reason != "verification") {
        if (previous != null) {
          cancel(ctx, key)
          save(ctx)
        }
      } else if (previous?.optString("reason") != reason) {
        val issue = previous ?: JSONObject().put("site", site.name)
        issues(ctx).put(key, issue.put("reason", reason))
        save(ctx)
      }
    }
    remind(ctx)
  }

  private fun remind(ctx: Context) {
    val now = System.currentTimeMillis()
    val data = issues(ctx)
    for (key in data.keys()) {
      val issue = data.getJSONObject(key)
      val last = issue.optLong("sent")
      if (last > 0 && now - last in 0 until REPEAT) continue
      val site = PhoneSite.valueOf(issue.getString("site"))
      val local = key.startsWith("phone/")
      val source = if (local) "手机" else "服务端容器"
      val action = if (issue.getString("reason") == "login") "登录" else "验证"
      val intent = if (local) Intent(ctx, ListingActivity::class.java)
        .setData(Uri.parse("goods-hunter://repair/" + issue.getString("id")))
        else app(ctx, "collector/" + site.name.replace("_", "").lowercase())
      if (post(ctx, key, ALERT, "${site.displayName} · 需要$action", "${source}采集受阻，点此处理后继续定时采集。",
          if (local) "立即$action" else "处理容器采集", intent)) {
        issue.put("sent", now)
        save(ctx)
      }
    }
  }
}
