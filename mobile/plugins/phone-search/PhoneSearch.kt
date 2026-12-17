package com.honmameiko.goodshunter

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.ViewManager
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject
import org.json.JSONTokener

private const val REQUEST_PHONE_BATCH = 7416
private const val REQUEST_PHONE_PREPARATION = 7417
private const val REQUEST_PHONE_CHECK = 7418
private const val MAX_SEARCH_URL_CHARS = 4096
internal const val MAX_RESULT_CHARS = 150_000
private const val MAX_EXTRACTION_REPLY_CHARS = MAX_RESULT_CHARS * 2 + 2048
private const val MAX_DIAGNOSTIC_REPLY_CHARS = 8192
private const val MAX_LINK_DIAGNOSTICS = 6
private const val SEARCH_URL = "searchUrl"
private const val VERIFICATION_ONLY = "verificationOnly"
internal const val SEARCH_URLS = "searchUrls"
internal const val SEARCH_CHECKS = "searchChecks"
internal const val SEARCH_STATUS = "status"
internal const val REQUIRE_YAHOO_LOGIN = "requiresYahooLogin"
internal const val MAX_PHONE_CHECK_PAGES = 32
internal const val PAGE_URL = "pageUrl"
internal const val ITEMS = "items"
internal const val DIAGNOSTIC_REPORT = "diagnosticReport"
private const val MODULE_NAME = "GoodsHunterPhoneSearch"

internal enum class SearchAddressField(val label: String) {
  SCHEME("协议"), USER_INFO("用户信息"), PORT("端口"), HOST("主机"), PATH("规范化路径"),
}

internal enum class PhoneSite(
  val displayName: String,
  val searchHost: String,
  val searchPath: String,
  val searchDefaults: Map<String, String>,
  val searchCheckLabels: Map<String, String>,
  val navigationHosts: Set<String> = emptySet(),
) {
  SURUGAYA(
    "骏河屋", "www.suruga-ya.jp", "/search",
    mapOf("search_word" to "", "category" to "", "page" to "1", "adult_s" to "2", "is_marketplace" to "", "rankBy" to ""),
    mapOf("search_word" to "关键词", "rankBy" to "排序", "inStock" to "缺货", "is_marketplace" to "展示优先",
      "page" to "分页", "category" to "分类", "adult_s" to "成人筛选"),
  ),
  YAHOO(
    "Yahoo! オークション", "auctions.yahoo.co.jp", "/search/search",
    mapOf("p" to "", "auccat" to "", "b" to "1", "n" to "50", "s1" to "", "o1" to ""),
    mapOf("p" to "关键词", "auccat" to "分类", "b" to "起始条目", "n" to "每页条数", "s1" to "排序", "o1" to "排序方向"),
    setOf("page.auctions.yahoo.co.jp", "login.yahoo.co.jp"),
  ),
  MERCARI(
    "Mercari", "jp.mercari.com", "/search",
    mapOf("keyword" to "", "sort" to "", "order" to "", "page_token" to ""),
    mapOf("keyword" to "关键词", "sort" to "排序", "order" to "排序方向", "page_token" to "分页"),
  ),
  MANDARAKE(
    "Mandarake", "order.mandarake.co.jp", "/order/listPage/list",
    mapOf("keyword" to "", "page" to "1"),
    mapOf("keyword" to "关键词", "page" to "分页"),
  ),
  YAHOO_FLEAMARKET(
    "Yahoo! フリマ", "paypayfleamarket.yahoo.co.jp", "/search",
    mapOf("withSpeller" to "", "sort" to "", "order" to "", "open" to "", "page" to "1"),
    mapOf("withSpeller" to "关键词补正", "sort" to "排序", "order" to "排序方向", "open" to "出售状态", "page" to "分页"),
    setOf("login.yahoo.co.jp"),
  ),
  XIANYU(
    "闲鱼", "www.goofish.com", "/search",
    mapOf("q" to "", "page" to "1"),
    mapOf("q" to "关键词", "page" to "分页"),
    setOf("passport.goofish.com"),
  );

  private fun invalidOrigin(url: Uri, allowNavigation: Boolean): SearchAddressField? = when {
    url.scheme != "https" -> SearchAddressField.SCHEME
    url.userInfo != null -> SearchAddressField.USER_INFO
    url.port != -1 && url.port != 443 -> SearchAddressField.PORT
    url.host != searchHost && !(allowNavigation &&
      (url.host?.let(navigationHosts::contains) == true || isMandarakeHomepage(url))) -> SearchAddressField.HOST
    else -> null
  }

  fun allowedPage(url: Uri) = invalidOrigin(url, allowNavigation = true) == null

  fun isMandarakeHomepage(url: Uri): Boolean =
    this == MANDARAKE && isHTTPSHost(url, "www.mandarake.co.jp") &&
      (url.encodedPath.isNullOrEmpty() || url.encodedPath == "/") && url.encodedQuery == null

  fun navigationFailure(url: Uri): SearchAddressField? = invalidOrigin(url, allowNavigation = true)

  fun searchAddressFailure(url: Uri): SearchAddressField? {
    invalidOrigin(url, allowNavigation = false)?.let { return it }
    val path = normalizedSearchPath(url) ?: return SearchAddressField.PATH
    if (this != YAHOO_FLEAMARKET) return if (path == searchPath) null else SearchAddressField.PATH
    val prefix = "$searchPath/"
    val keyword = path.removePrefix(prefix)
    return if (path.startsWith(prefix) && keyword.isNotEmpty() && '/' !in keyword) null else SearchAddressField.PATH
  }

  fun searchPage(url: Uri) = searchAddressFailure(url) == null
}

private const val YAHOO_LOGIN_HOST = "login.yahoo.co.jp"
private const val YAHOO_AUTHORIZATION_HOST = "auth.login.yahoo.co.jp"
private const val YAHOO_ACCOUNT_HOST = "account.edit.yahoo.co.jp"
private val yahooPublicHosts = setOf(
  YAHOO_LOGIN_HOST, YAHOO_AUTHORIZATION_HOST, YAHOO_ACCOUNT_HOST,
  "auctions.yahoo.co.jp", "page.auctions.yahoo.co.jp", "www.yahoo.co.jp", "yahoo.co.jp",
)

private fun isHTTPSHost(url: Uri, host: String): Boolean =
  url.scheme == "https" && (url.encodedAuthority == host || url.encodedAuthority == "$host:443")

private fun yahooSignInPage(url: Uri, continuing: Boolean): Boolean = when {
  isHTTPSHost(url, YAHOO_LOGIN_HOST) -> true
  !continuing -> false
  isHTTPSHost(url, YAHOO_ACCOUNT_HOST) -> true
  isHTTPSHost(url, YAHOO_AUTHORIZATION_HOST) -> url.encodedPath == "/yconnect/v2/authorization"
  else -> false
}

private fun yahooAuctionReturn(url: Uri): Boolean =
  isHTTPSHost(url, PhoneSite.YAHOO.searchHost) || isHTTPSHost(url, "page.auctions.yahoo.co.jp")

internal fun yahooSignInURL(taskURL: String): String =
  Uri.parse("https://$YAHOO_LOGIN_HOST/config/login").buildUpon()
    .appendQueryParameter(".src", "auc").appendQueryParameter(".intl", "jp")
    .appendQueryParameter(".done", taskURL).build().toString()

private fun yahooNavigationReport(url: Uri, authenticating: Boolean, redirect: Boolean): String = buildString {
  val field = PhoneSite.YAHOO.navigationFailure(url)
  val host = url.host?.takeIf(yahooPublicHosts::contains)
  val reason = when {
    field != null && field != SearchAddressField.HOST -> field.label
    host != null && !isHTTPSHost(url, host) -> "主机或端口格式"
    host == YAHOO_ACCOUNT_HOST || host == YAHOO_AUTHORIZATION_HOST -> "认证范围"
    else -> SearchAddressField.HOST.label
  }
  val path = when (val path = url.encodedPath) {
    "/", "/config/login", "/ncaptcha", "/yconnect/v2/authorization", "/address" -> path
    else -> "已隐藏"
  }
  appendLine(if (authenticating) "Yahoo 登录／追加认证期间拦截了页面跳转" else "Yahoo 搜索期间拦截了页面跳转")
  appendLine("失败字段　$reason")
  appendLine("目标协议　" + when (url.scheme) {
    "https", "http" -> url.scheme
    null -> "缺省"
    else -> "非网页协议"
  })
  appendLine("目标主机　${host ?: if (url.host == null) "缺省" else "其他主机（已隐藏）"}")
  if (host != null) appendLine("目标路径　$path")
  append("网页重定向　" + if (redirect) "是" else "否")
}

private fun normalizedSearchPath(url: Uri) = url.encodedPath?.trimEnd('/')

private fun sameSearchPath(expected: Uri, actual: Uri) =
  normalizedSearchPath(expected) == normalizedSearchPath(actual)

private val publicPathSegments = setOf("search", "closedsearch", "category", "jp", "auction", "login", "order", "listpage", "list")

private fun safeAddressValue(site: PhoneSite, url: Uri, field: SearchAddressField): String = when (field) {
  SearchAddressField.SCHEME -> when (url.scheme) {
    null -> "缺省"
    "https", "http", "about" -> url.scheme.orEmpty()
    else -> "其他协议"
  }
  SearchAddressField.USER_INFO -> if (url.userInfo == null) "无" else "存在（已隐藏）"
  SearchAddressField.PORT -> if (url.port == -1) "缺省（HTTPS 443）" else url.port.toString()
  SearchAddressField.HOST -> url.host?.let { host ->
    host.takeIf { it == site.searchHost || it in site.navigationHosts } ?: "其他主机（已隐藏）"
  } ?: "缺省"
  SearchAddressField.PATH -> normalizedSearchPath(url)?.let { path ->
    if (path.isEmpty()) "空路径" else path.split('/').joinToString("/") { segment ->
      if (segment.isEmpty() || segment.lowercase() in publicPathSegments) segment else "{段:${segment.length}}"
    }
  } ?: "缺省"
}

internal fun phoneSite(url: String): PhoneSite? {
  if (url.length > MAX_SEARCH_URL_CHARS) return null
  val uri = Uri.parse(url)
  return PhoneSite.entries.firstOrNull { it.searchPage(uri) }
}

internal fun PhoneSite.isSignInPage(url: Uri): Boolean {
  if (this == PhoneSite.YAHOO) return yahooSignInPage(url, continuing = true)
  if (!allowedPage(url)) return false
  return when (this) {
    PhoneSite.YAHOO_FLEAMARKET -> yahooSignInPage(url, continuing = false)
    PhoneSite.XIANYU -> url.host == "passport.goofish.com" ||
      (url.host == searchHost && (url.path == "/login" || url.path?.startsWith("/login/") == true))
    else -> false
  }
}

internal fun phoneTaskPage(site: PhoneSite, url: String): String =
  if (site == PhoneSite.YAHOO) yahooTaskPageTarget(Uri.parse(url)) ?: url else url

internal fun matchesPhoneTask(site: PhoneSite, startURL: String, url: String): Boolean {
  if (url.length > MAX_SEARCH_URL_CHARS) return false
  val current = Uri.parse(url)
  val expected = Uri.parse(startURL)
  yahooAlternatePath(site, current)?.let { return yahooAlternateMismatch(expected, current, it) == null }
  if (!site.searchPage(current)) return false
  return sameSearchPath(expected, current) &&
    site.searchDefaults.keys.none { searchMismatch(site, expected, current, it) != null }
}

@Suppress("SetJavaScriptEnabled")
internal fun WebView.configurePhoneSearchSettings() {
  settings.apply {
    javaScriptEnabled = true
    domStorageEnabled = true
    allowFileAccess = false
    allowContentAccess = false
    displayZoomControls = false
    mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
  }
}

internal fun isCloudflareChallenge(headers: Map<String, String>?): Boolean =
  headers?.any { (name, value) ->
    name.equals("cf-mitigated", ignoreCase = true) && value.trim().equals("challenge", ignoreCase = true)
  } == true

private val knownSortValues = setOf(
  "relavancy(int)", "price:ascending", "price:descending", "modificationTime:descending",
  "release_date(int):ascending", "release_date(int):descending",
)
private val numericSearchValue = Regex("[0-9]{1,10}")

private fun searchValue(site: PhoneSite, url: Uri, key: String): String? =
  url.getQueryParameter(key) ?: site.searchDefaults[key]

private fun searchMismatch(site: PhoneSite, expected: Uri, actual: Uri, key: String): String? = when {
  // Keep the installed app's comparison. The plural getter is only used to count occurrences.
  actual.getQueryParameters(key).size > 1 -> "页面参数重复"
  searchValue(site, expected, key) != searchValue(site, actual, key) -> "归一化值不同"
  else -> null
}

private fun decodeQueryComponent(value: String): String? = try {
  URLDecoder.decode(value, Charsets.UTF_8.name())
} catch (_: IllegalArgumentException) {
  null
}

private data class EncodedSearchField(val name: String, val value: String)

private fun searchCheckParameters(keys: Set<String>, url: Uri): Map<String, List<EncodedSearchField>> =
  url.encodedQuery.orEmpty().splitToSequence('&').mapNotNull { field ->
    val encodedKey = field.substringBefore('=')
    val key = decodeQueryComponent(encodedKey)
    if (key == null || key !in keys) null else key to EncodedSearchField(encodedKey, field.substringAfter('=', ""))
  }.groupBy({ it.first }, { it.second })

private data class YahooResultPath(val keyword: String?, val category: String?)

private fun yahooResultPath(url: Uri): YahooResultPath? {
  val prefix = "${PhoneSite.YAHOO.searchPath}/"
  val path = normalizedSearchPath(url)?.takeIf { it.startsWith(prefix) } ?: return null
  val parts = path.removePrefix(prefix).split('/', limit = 3)
  if (parts.size != 2 || parts.any(String::isEmpty)) return null
  return YahooResultPath(
    parts[0].replace("+", "%2B").let(::decodeQueryComponent),
    parts[1].takeIf { it.all { digit -> digit in '0'..'9' } },
  )
}

private fun yahooAlternatePath(site: PhoneSite, url: Uri): YahooResultPath? =
  if (site == PhoneSite.YAHOO && site.allowedPage(url) && url.host == site.searchHost) yahooResultPath(url) else null

private fun yahooQuery(url: Uri): Map<String, String>? {
  val values = mutableMapOf<String, String>()
  for (field in url.encodedQuery.orEmpty().split('&')) {
    if (field.isEmpty()) continue
    if (';' in field) return null
    val key = decodeQueryComponent(field.substringBefore('=')) ?: return null
    val value = decodeQueryComponent(field.substringAfter('=', "")) ?: return null
    if (values.put(key, value) != null) return null
  }
  return values
}

private fun yahooAlternateMismatch(expected: Uri, actual: Uri, path: YahooResultPath): String? {
  val task = yahooQuery(expected) ?: return "任务参数无效"
  val page = yahooQuery(actual) ?: return "页面参数重复或编码无效"
  val category = task["auccat"].orEmpty().ifEmpty { "0" }
  if (path.keyword.isNullOrEmpty() || path.keyword != task["p"] || path.keyword != task["va"]) return "路径关键词与任务不一致"
  if (path.category != category) return "路径分类与任务不一致"
  if (page["p"]?.let { it != path.keyword } == true) return "关键词参数与路径冲突"
  if (page["auccat"]?.let { it.ifEmpty { "0" } != category } == true) return "分类参数与路径冲突"
  if (page["s1"].isNullOrEmpty() || page["o1"].isNullOrEmpty()) return "页面缺少排序参数，无法确认是「新着順」"
  val defaults = PhoneSite.YAHOO.searchDefaults
  if (listOf("b", "n").any { key ->
      (task[key] ?: defaults[key]) != defaults[key] || (page[key] ?: defaults[key]) != defaults[key]
    }) return "分页与任务不一致"
  if (page["s1"] != task["s1"] || page["o1"] != task["o1"]) return "排序与任务不一致"
  if (page.keys.any { it !in task && it !in defaults }) return "页面含任务之外的筛选参数"
  for ((key, value) in task) {
    if (key in defaults) continue // The path, pagination and sort were checked above.
    if (page[key] != value) return "筛选参数 $key 与任务不一致"
  }
  return null
}

private fun yahooCompleteParametersTarget(expected: Uri, actual: Uri): String? {
  val site = PhoneSite.YAHOO
  if (!site.searchPage(expected)) return null
  val path = yahooAlternatePath(site, actual) ?: return null
  val target = expected.buildUpon().encodedPath(actual.encodedPath).fragment(null).build()
  return target.toString().takeIf {
    it.length <= MAX_SEARCH_URL_CHARS && yahooAlternateMismatch(expected, target, path) == null
  }
}

private fun yahooTaskPageTarget(expected: Uri): String? {
  val site = PhoneSite.YAHOO
  if (!site.searchPage(expected)) return null
  val query = yahooQuery(expected) ?: return null
  val keyword = query["p"]?.takeIf { it.isNotBlank() && it != "." && it != ".." } ?: return null
  val category = query["auccat"].orEmpty().ifEmpty { "0" }
  val target = expected.buildUpon().encodedPath(site.searchPath).appendPath(keyword).appendPath(category).fragment(null).build()
  val path = yahooAlternatePath(site, target) ?: return null
  return target.toString().takeIf {
    it.length <= MAX_SEARCH_URL_CHARS && yahooAlternateMismatch(expected, target, path) == null
  }
}

internal fun yahooExpectedConditions(startURL: String): JSONObject {
  val expected = yahooQuery(Uri.parse(startURL)).orEmpty()
  return JSONObject().apply {
    for (key in listOf("p", "va", "s1", "o1")) put(key, expected[key])
  }
}

private fun yahooControlTarget(expected: Uri, actual: Uri, changes: Map<String, String>): String? {
  val site = PhoneSite.YAHOO
  val path = yahooAlternatePath(site, actual) ?: return null
  if (!site.searchPage(expected) || yahooAlternateMismatch(expected, actual, path) != null) return null
  val current = yahooQuery(actual) ?: return null
  if (current["s1"] != "new" || current["o1"] != "d" || !current.keys.containsAll(changes.keys)) return null
  val query = actual.encodedQuery ?: return null
  val changed = query.split('&').joinToString("&") { field ->
    val value = decodeQueryComponent(field.substringBefore('='))?.let(changes::get)
    if (value == null) field else field.substringBefore('=') + "=" + URLEncoder.encode(value, Charsets.UTF_8.name())
  }
  return actual.buildUpon().encodedQuery(changed).fragment(null).build().toString()
    .takeIf { it.length <= MAX_SEARCH_URL_CHARS }
}

private fun yahooProbeAddressMatches(target: Uri, actual: Uri): Boolean {
  val site = PhoneSite.YAHOO
  if (yahooAlternatePath(site, target) == null || yahooAlternatePath(site, actual) == null ||
      !sameSearchPath(target, actual)) return false
  val requested = yahooQuery(target) ?: return false
  return yahooQuery(actual) == requested
}

private fun yahooReadOnlyReport(expected: Uri, actual: Uri): String = buildString {
  val site = PhoneSite.YAHOO
  val path = normalizedSearchPath(actual)
  val fieldsInPath = yahooResultPath(actual)
  val pathKeyword = fieldsInPath?.keyword
  val pathCategory = fieldsInPath?.category
  val keyword = searchValue(site, expected, "p")
  val category = searchValue(site, expected, "auccat").orEmpty().ifEmpty { "0" }
  fun pathState(value: String?, task: String?) = when {
    path == site.searchPath -> "缺省"
    value != null && value == task -> "匹配"
    else -> "冲突"
  }
  appendLine("路径关键词　${pathState(pathKeyword, keyword)}")
  appendLine("路径分类　${pathState(pathCategory, category)}")

  val keys = setOf("p", "va", "auccat", "b", "n", "s1", "o1", "is_postage_mode", "dest_pref_code", "exflg", "rc_ng")
  val fields = searchCheckParameters(keys, actual)
  for (key in keys) {
    val entries = fields[key].orEmpty()
    val value = entries.singleOrNull()?.value?.let(::decodeQueryComponent)
    val task = when (key) {
      "va" -> expected.getQueryParameter("va") ?: keyword
      "auccat" -> category
      else -> searchValue(site, expected, key)
    }
    val pathValue = when (key) {
      "p", "va" -> pathKeyword
      "auccat" -> pathCategory
      else -> null
    }
    val normalized = if (key == "auccat") value?.ifEmpty { "0" } else value
    val status = when {
      entries.isEmpty() -> "缺省"
      normalized == null || normalized != task || (pathValue != null && normalized != pathValue) -> "冲突"
      else -> "匹配"
    }
    appendLine("$key　$status")
  }
}

private fun yahooParameterSummary(expected: Uri, url: Uri): String? {
  val task = yahooQuery(expected) ?: return null
  val query = yahooQuery(url) ?: return null
  return listOf("s1", "o1", "va").joinToString(" · ") { key ->
    val value = query[key]
    "$key " + when {
      value == null -> "缺省"
      value == task[key] -> "匹配"
      else -> "冲突"
    }
  }
}

private fun yahooOriginalAddressReport(expected: Uri, page: String, original: String?): String {
  val unknown = "WebView 原始搜索地址　未知"
  if (original == null || original.length > MAX_SEARCH_URL_CHARS) return unknown
  val site = PhoneSite.YAHOO
  val url = Uri.parse(original)
  if (!site.searchPage(url) && yahooAlternatePath(site, url) == null) return unknown
  val fields = yahooParameterSummary(expected, url) ?: return "WebView 原始搜索地址　参数无效"
  return "WebView 原始地址与落地地址　" + (if (original == page) "一致" else "不同") + "\n$fields"
}

private fun yahooResultStateSummary(result: JSONObject): String = buildString {
  fun state(value: JSONObject, key: String) = when (value.optString(key)) {
    "match" -> "匹配"
    "missing" -> "缺省"
    "conflict" -> "冲突"
    else -> "未知"
  }
  fun requestSummary(heading: String, request: JSONObject) {
    appendLine(heading + "　排序参数 " + state(request, "sort") + " · va " + state(request, "va"))
  }
  val visibleResults = result.optBoolean("visibleResults")
  appendLine("可识别的拍卖结果　" + if (visibleResults) "有" else "未识别")
  when (result.optString("emptyState")) {
    "exact" -> appendLine("站方无结果提示　没有匹配商品")
    "fallback" -> appendLine("站方无结果提示　已放宽关键词或显示替代结果")
    else -> if (!visibleResults) appendLine("站方无结果提示　未确认")
  }
  val applied = result.optJSONObject("appliedListing")
  val association = when (applied?.optString("association")) {
    "ordered" -> "商品及顺序对应"
    "projected" -> "可见商品及顺序对应"
    "empty" -> "站方确认无匹配商品"
    else -> null
  }
  appendLine("与当前列表绑定的站方状态　" + (association ?: "未知"))
  val sort = if (association == null) "未知" else when (applied?.optString("mode")) {
    "newest" -> "新着順"
    "ending-soon" -> "残り時間の短い順"
    "recommended" -> "おすすめ順"
    "other" -> "其他排序"
    else -> if (applied?.optString("sort") == "match") "新着順" else "未知"
  }
  val keyword = if (association == null) "未知" else when (applied?.optString("query")) {
    "match" -> "匹配"
    "different" -> "冲突"
    else -> "未知"
  }
  appendLine("站方结果排序　$sort · 应用的搜索关键词　$keyword")
  val comparison = when (result.optString("listComparison")) {
    "first" -> "已记下本次商品顺序"
    "same" -> "商品及顺序相同"
    "changed" -> "商品或顺序有变化"
    else -> "未知"
  }
  appendLine("和上一次列表采样对照　$comparison")
  result.optJSONObject("cardTiming")?.let { timing ->
    val visible = timing.optInt("visible", -1)
    val usable = timing.optInt("usable", -1)
    if (visible in 1..120 && usable in 0..visible) {
      appendLine("拍卖卡片时间字段覆盖　$usable / $visible")
      val pairs = usable * (usable - 1) / 2
      fun orderSummary(label: String, inversions: String, ties: String) {
        val reverse = timing.optInt(inversions, -1)
        val equal = timing.optInt(ties, -1)
        if (pairs > 0 && reverse in 0..pairs && equal in 0..pairs - reverse) {
          appendLine("$label　逆序 $reverse · 并列 $equal · 共 $pairs 对")
        }
      }
      orderSummary("卡片 end 升序", "endAscendingInversions", "endTies")
      orderSummary("卡片 st 降序（字段语义待证实）", "stDescendingInversions", "stTies")
      val legacy = timing.optInt("legacyCompared", -1)
      val mismatches = timing.optInt("legacyMismatches", -1)
      if (legacy in 1..visible && mismatches in 0..legacy) {
        appendLine("同商品结束时间交叉校对　${legacy - mismatches} / $legacy 一致")
      }
    }
  }
  val structuredList = when (result.optString("structuredList")) {
    "match" -> "商品及顺序对应"
    "conflict" -> "只找到与当前列表不同的数据"
    "missing" -> "缺省"
    else -> "未知"
  }
  appendLine("页面内结构化商品列表　$structuredList")
  val inlineJSON = result.optInt("inlineJSON", -1)
  if (inlineJSON in 0..999) appendLine("页面内 JSON 脚本数　$inlineJSON")
  result.optJSONObject("inlineState")?.let { inline ->
    val marker = if (inline.optString("marker") == "next") "__NEXT_DATA__" else "普通 JSON"
    val scan = when (inline.optString("scan")) {
      "complete" -> "读取完成"
      "limited" -> "超出采样范围"
      "invalid" -> "格式无效"
      else -> "未知"
    }
    appendLine("页面 JSON 结构　$marker · $scan")
    fun knownFields(key: String): String? = inline.optJSONArray(key)?.let { fields ->
      val observed = (0 until minOf(fields.length(), 8)).map(fields::optString).toSet()
      val names = listOf("s1", "o1", "va", "sort", "sortBy", "sortOrder", "keyword", "searchParams")
        .filter { it in observed }
      names.joinToString("、").ifEmpty { "无" }
    }
    knownFields("fields")?.let { appendLine("JSON 已识别字段　$it") }
    if (marker == "__NEXT_DATA__") {
      appendLine("JSON 导航 query 字段　" + (knownFields("rootQueryFields") ?: "未知"))
      appendLine("JSON pageProps 字段　" + (knownFields("pagePropsFields") ?: "未知"))
      val total = inline.optInt("pagePropsTotal", -1)
      val covered = inline.optInt("pagePropsCovered", -1)
      if (total in 1..120 && covered in 0..total) {
        appendLine("JSON pageProps 可见商品覆盖　$covered / $total")
      } else {
        appendLine("JSON pageProps 可见商品覆盖　未知")
      }
    }
    val association = inline.optString("association")
    val rows = when (association) {
      "ordered" -> "有一组候选与当前列表完全同序"
      "projected" -> "有一组较长候选筛出可见商品后完全同序"
      "reordered" -> "商品相同，顺序不同"
      "partial" -> "仅对应部分商品"
      "ambiguous" -> "多组候选与当前列表同序"
      "none" -> "未找到对应的商品序列"
      else -> "未知"
    }
    appendLine("JSON 商品序列　$rows")
    val sourceArrayTotal = inline.optInt("sourceArrayTotal", -1)
    if (association == "projected" && sourceArrayTotal in 2..240) {
      appendLine("JSON 同序候选原数组　$sourceArrayTotal 行")
    }
    val comparedArrays = inline.optInt("comparedArrays", -1)
    val oversizedArrays = inline.optInt("oversizedArrays", -1)
    if (comparedArrays in 0..8000 && oversizedArrays in 0..8000) {
      appendLine("JSON 已对照数组　$comparedArrays · 超长未对照 $oversizedArrays")
    }
    if (association == "ordered" || association == "projected") {
      fun sortShape(type: String) = when (type) {
        "string" -> "文本"
        "number" -> "数字"
        "boolean" -> "布尔值"
        "object" -> "对象"
        "array" -> "数组"
        "null" -> "空值"
        "ambiguous" -> "多组，无法区分"
        else -> "缺省"
      }
      appendLine("同组 JSON sort 类型　" + sortShape(inline.optString("sourceSort")))
      when (inline.optString("conditions")) {
        "present" -> requestSummary("同组 JSON 候选参数", inline)
        "ambiguous" -> appendLine("同组 JSON 候选参数　多组，无法区分")
        else -> appendLine("同组 JSON 候选参数　缺省")
      }
      inline.optJSONObject("sortProbe")?.let { sort ->
        val depth = sort.optInt("depth", -1)
        val candidate = when (sort.optString("state")) {
          "observed" -> if (depth in 0..4) "向上 $depth 层 · " + sortShape(sort.optString("kind")) else "未知"
          "missing" -> "附近缺省"
          "ambiguous" -> "同一层有多组候选"
          "limited" -> "超出采样范围"
          else -> "未知"
        }
        appendLine("列表附近 sort 候选　$candidate")
        val comparison = when (sort.optString("comparison")) {
          "first" -> "已记下本次状态"
          "same" -> "同一位置，值相同"
          "changed" -> "同一位置，值有变化"
          "location-changed" -> "来源位置有变化"
          else -> "未知"
        }
        appendLine("sort 候选与对照基线　$comparison")
      }
    }
  }
  val pageData = result.optJSONObject("pageData")
  if (pageData != null) {
    val association = pageData.optString("association")
    val description = when (association) {
      "all" -> "商品及顺序对应"
      "partial" -> "仅对应部分商品"
      "conflict" -> "商品或顺序不对应"
      else -> "缺省"
    }
    appendLine("站方 pageData 商品摘要　$description")
    if (association == "all" || association == "partial") {
      appendLine("pageData 导航关键词　" + state(pageData, "keyword"))
      requestSummary("pageData 导航参数", pageData)
    }
  }
  val navigation = result.optJSONObject("navigation")
  if (navigation != null) {
    val address = when (navigation.optString("address")) {
      "same" -> "一致"
      "different" -> "不同"
      else -> "未知"
    }
    appendLine("文档导航与当前地址　$address")
    val redirects = navigation.optInt("redirects", -1)
    if (redirects in 0..999) appendLine("文档可见重定向次数　$redirects")
    requestSummary("文档导航请求", navigation)
  } else {
    appendLine("文档导航请求　未知")
  }
  val sameSiteRequests = result.optInt("sameSiteRequests", -1)
  val searchRequests = result.optInt("searchRequests", -1)
  if (sameSiteRequests in 0..999 && searchRequests in 0..sameSiteRequests) {
    appendLine("本次文档同站请求　$sameSiteRequests · 搜索路由候选 $searchRequests")
    if (searchRequests == 1) result.optJSONObject("request")?.let { requestSummary("唯一候选请求", it) }
    appendLine("请求记录与当前列表的对应关系尚未核实。")
  }
}

private fun searchCheckReport(site: PhoneSite, startURL: String, pageURL: String): String = buildString {
  appendLine("页面加载完成 · App 内网页")
  appendLine("地址长度　任务 ${startURL.length} · 页面 ${pageURL.length}")
  if (pageURL.length > MAX_SEARCH_URL_CHARS) {
    append("未通过：页面地址超过 ${MAX_SEARCH_URL_CHARS} 字符")
    return@buildString
  }
  val expected = Uri.parse(startURL)
  val actual = Uri.parse(pageURL)
  yahooAlternatePath(site, actual)?.let { alternate ->
    val mismatch = yahooAlternateMismatch(expected, actual, alternate)
    appendLine(if (mismatch == null) "通过" else "未通过：$mismatch")
    append(yahooReadOnlyReport(expected, actual))
    return@buildString
  }
  val addressFailure = site.searchAddressFailure(actual)
  if (addressFailure != null) {
    appendLine("未通过：页面地址校验失败")
    appendLine("首个失败字段　${addressFailure.label}")
    appendLine("任务　${safeAddressValue(site, expected, addressFailure)}")
    appendLine("页面　${safeAddressValue(site, actual, addressFailure)}")
    append("站点验证和商品列表　未检查")
    return@buildString
  }
  if (!sameSearchPath(expected, actual)) {
    append("未通过：关键词路径与任务不一致")
    return@buildString
  }

  val expectedFields = searchCheckParameters(site.searchCheckLabels.keys, expected)
  val actualFields = searchCheckParameters(site.searchCheckLabels.keys, actual)
  val firstMismatch = site.searchDefaults.keys.firstOrNull { searchMismatch(site, expected, actual, it) != null }
  if (firstMismatch == null) {
    appendLine("通过")
  } else {
    appendLine("未通过：${site.searchCheckLabels.getValue(firstMismatch)} · ${searchMismatch(site, expected, actual, firstMismatch)}")
  }

  val hiddenValues = mutableMapOf<String, Int>()
  fun safeValue(key: String, value: String?, encoded: String? = null): String {
    if (value == null) return "未指定"
    if (value.isEmpty()) return "空值"
    val visible = when (key) {
      "rankBy" -> value in knownSortValues
      "inStock" -> value.equals("On", ignoreCase = true) || value.equals("Off", ignoreCase = true)
      "is_marketplace" -> value == "0" || value == "1"
      "page", "category", "adult_s", "auccat", "b", "n" -> numericSearchValue.matches(value)
      "s1" -> value == "new"
      "o1" -> value == "d"
      "sort" -> value == "created_at" || value == "openTime"
      "order" -> value == "desc"
      "withSpeller", "open" -> value == "0" || value == "1"
      else -> false
    }
    if (visible) return encoded ?: value
    val number = hiddenValues.getOrPut(value) { hiddenValues.size + 1 }
    return "匿名 $number（${value.length} 字符）"
  }

  fun rawValue(key: String, fields: List<EncodedSearchField>): String {
    if (fields.isEmpty()) return "缺省"
    if (fields.size > 1) return "${fields.size} 个值"
    val (name, raw) = fields.single()
    val decoded = decodeQueryComponent(raw) ?: return "编码无效"
    val encoding = listOfNotNull(
      if (name != key) "键名转义" else null,
      if ('+' in raw) "+" else null,
      if ("%20" in raw) "%20" else null,
      if (raw.contains("%2B", ignoreCase = true)) "%2B" else null,
    )
    val value = safeValue(key, decoded, raw)
    return if (encoding.isEmpty()) value else "$value · ${encoding.joinToString(" ")}"
  }

  for ((key, label) in site.searchCheckLabels) {
    val status = if (key in site.searchDefaults) searchMismatch(site, expected, actual, key) ?: "一致" else "仅记录"
    val expectedRaw = rawValue(key, expectedFields[key].orEmpty())
    val actualRaw = rawValue(key, actualFields[key].orEmpty())
    appendLine()
    appendLine("$label $key · $status")
    appendLine("任务　$expectedRaw → ${safeValue(key, searchValue(site, expected, key))}")
    appendLine("页面　$actualRaw → ${safeValue(key, searchValue(site, actual, key))}")
  }
  append("每行依次显示地址中的值和解码后的值。缺省字段使用默认值。")
}

private val extractionFailures = mapOf(
  "verification" to "检测到验证标记",
  "login" to "请先完成站点登录，再回到任务搜索页",
  "no-cards" to "未匹配到可见商品卡片",
  "too-many-cards" to "可见商品卡片超过上限",
  "invalid-cards" to "商品名称或详情链接无效",
  "invalid-prices" to "未读取到有效的商品价格",
  "invalid-search-state" to "结果页状态或页码与当前任务不一致",
  "yahoo-applied-missing-state" to "未找到雅虎当前结果的已应用搜索条件",
  "yahoo-applied-task-condition" to "雅虎任务的关键词或排序条件无法核对",
  "yahoo-applied-loading" to "雅虎结果页正在加载",
  "yahoo-applied-metadata" to "雅虎当前结果的搜索状态无法核对",
  "yahoo-applied-sort" to "雅虎当前结果未按任务要求的新着順排列",
  "yahoo-applied-query" to "雅虎当前结果使用的关键词与任务不一致",
  "yahoo-applied-list" to "雅虎站方数据与当前可见列表不一致",
  "yahoo-applied-empty-unverified" to "雅虎尚未确认当前任务无匹配商品",
  "script-error" to "读取脚本异常",
  "too-large" to "商品回包超过长度上限",
)

private val linkFailureReasons = mapOf(
  "title-anchor-missing" to "标题下未找到直接链接",
  "href-missing" to "标题链接缺少 href",
  "href-empty" to "标题链接的 href 为空",
  "url-invalid" to "地址无法解析",
  "script-href" to "标题链接指向脚本",
  "unsupported-scheme" to "链接协议不受支持",
  "insecure" to "链接使用 HTTP",
  "other-site-host" to "链接指向骏河屋的其他域名",
  "external-host" to "链接指向站外",
  "credentials-or-port" to "链接带用户信息或非默认端口",
  "path-mismatch" to "路径不符合商品详情格式",
  "id-missing" to "详情路径缺少商品编号",
  "id-chars" to "商品编号含当前格式不支持的字符",
  "href-format" to "地址写法不符合当前提取格式",
)

private val linkForms = mapOf(
  "missing" to "缺失",
  "empty" to "空值",
  "root-relative" to "站点根路径",
  "protocol-relative" to "省略协议的地址",
  "page-reference" to "仅查询或片段",
  "absolute" to "完整地址",
  "relative" to "相对路径",
)

private val idMarkLabels = mapOf(
  "dash" to "连字符", "underscore" to "下划线", "dot" to "点",
  "escape" to "百分号转义", "other" to "其他字符",
)

private val structureLabel = Regex("[A-Za-z…][A-Za-z0-9_…-]{0,39}")
private val structurePath = Regex("(?:/(?:smp|sp|mobile|product|products|detail|other|item|items|goods|search|jp|auction|shops|order|detailPage|\\{ID\\}(?:\\.(?:html|php))?)){1,8}")

private fun StringBuilder.appendRejectedLinks(report: JSONObject?) {
  val links = report?.optJSONArray("linkFailures") ?: return
  appendLine()
  appendLine("异常详情链接（按可见商品顺序，路径已脱敏）")
  for (index in 0 until minOf(links.length(), MAX_LINK_DIAGNOSTICS)) {
    val link = links.optJSONObject(index) ?: continue
    val card = link.optInt("card").takeIf { it in 1..120 } ?: continue
    val reason = linkFailureReasons[link.optString("reason")] ?: continue
    val form = linkForms[link.optString("form")] ?: continue
    val checked = linkForms[link.optString("checkedForm")] ?: continue
    appendLine("第 $card 张 · $reason")
    appendLine("链接形态　原始 $form · 校验 $checked")
    val path = link.optString("path").takeIf(structurePath::matches)
    if (path != null) {
      val marks = link.optJSONArray("idMarks")
      val idMarks = (0 until minOf(marks?.length() ?: 0, idMarkLabels.size)).mapNotNull {
        idMarkLabels[marks?.optString(it)]
      }
      val shape = listOfNotNull(path,
        idMarks.takeIf { it.isNotEmpty() }?.joinToString("、", "编号含"),
        "含查询参数".takeIf { link.optBoolean("query") },
        "含片段".takeIf { link.optBoolean("fragment") },
      )
      appendLine("脱敏路径　${shape.joinToString(" · ")}")
    }
    val titleMatches = link.optInt("titleMatches").coerceAtLeast(0)
    val rowMatches = link.optInt("rowMatches").coerceAtLeast(0)
    appendLine("可见且匹配格式的不同商品编号　标题内 $titleMatches · 同商品行 $rowMatches")
  }
  val otherLinks = (report?.optInt("invalidLinks") ?: 0) - MAX_LINK_DIAGNOSTICS
  if (otherLinks > 0) appendLine("另有 $otherLinks 条异常链接")
}

internal fun extractionSummary(outcome: String, report: JSONObject?): String = buildString {
  fun count(key: String): String =
    report?.optInt(key, -1)?.takeIf { it >= 0 }?.toString() ?: "未检查"
  fun flag(key: String): String = when (report?.opt(key)) {
    true -> "是"
    false -> "否"
    else -> "未检查"
  }
  appendLine("本次提取 · $outcome")
  appendLine("验证标题命中　${flag("verificationTitle")}")
  appendLine("验证节点　${count("verificationMarkers")} · 可见 ${count("visibleVerificationMarkers")}")
  appendLine("结果容器存在　${flag("resultContainer")}")
  appendLine("候选卡片　${count("candidates")} · 可见 ${count("visibleCards")}")
  if (report?.opt("yahooApplied") == true) appendLine("雅虎站方结果校验　新着順及搜索关键词已核对")
  appendLine("名称无效　${count("invalidNames")} · 详情链接无效 ${count("invalidLinks")}")
  if (report?.has("invalidPrices") == true) appendLine("价格无效　${count("invalidPrices")}")
  if (report?.has("skippedCards") == true) appendLine("已略过卡片　${count("skippedCards")}")
  if (report?.has("skippedSoldOut") == true) {
    appendLine("售罄　${count("skippedSoldOut")} · 需站点确认　${count("skippedAdultConfirmation")}")
  }
  append("商品回包字符数　${count("payloadChars")} · 上限 $MAX_RESULT_CHARS")
  appendRejectedLinks(report)
}

private fun structureSummary(report: JSONObject): String = buildString {
  report.optInt("viewportWidth").takeIf { it in 1..10000 }?.let { appendLine("网页视口宽度　$it CSS px") }
  val path = report.optString("path").takeIf(structurePath::matches) ?: "未找到同站链接"
  appendLine("详情链接格式　$path")
  appendLine("旧卡片匹配　${report.optInt("legacyCards").coerceAtLeast(0)}")
  appendLine("商品链接匹配　${report.optInt("detailLinks").coerceAtLeast(0)} · 可见 ${report.optInt("visibleDetailLinks").coerceAtLeast(0)}")
  appendLine()
  appendLine("点选元素与祖先（由内到外，按标签和类计数）")
  val nodes = report.optJSONArray("nodes") ?: return@buildString
  for (index in 0 until minOf(12, nodes.length())) {
    val node = nodes.optJSONObject(index) ?: continue
    val tag = node.optString("tag").takeIf(structureLabel::matches) ?: "…"
    val id = node.optString("id").takeIf(structureLabel::matches)
    val classes = node.optJSONArray("classes")
    val names = (0 until minOf(6, classes?.length() ?: 0)).mapNotNull {
      classes?.optString(it)?.takeIf(structureLabel::matches)
    }
    val signature = listOfNotNull(tag, id?.let { "id=$it" }, names.takeIf { it.isNotEmpty() }?.joinToString(" ", "class="))
    appendLine("${signature.joinToString("　")}　匹配 ${node.optInt("matches").coerceAtLeast(0)} · 可见 ${node.optInt("visible").coerceAtLeast(0)}")
  }
}

private fun decodeScriptText(raw: String?): String? =
  raw?.let { runCatching { JSONTokener(it).nextValue() as? String }.getOrNull() }

internal fun decodeDiagnosticReply(raw: String?): JSONObject? =
  decodeSearchReply(raw, MAX_DIAGNOSTIC_REPLY_CHARS)

internal fun decodeExtractionReply(raw: String?): JSONObject? =
  decodeSearchReply(raw, MAX_EXTRACTION_REPLY_CHARS)

private fun decodeSearchReply(raw: String?, limit: Int): JSONObject? =
  decodeScriptText(raw)?.takeIf { it.length <= limit }
    ?.let { runCatching { JSONObject(it) }.getOrNull() }

@ReactModule(name = MODULE_NAME)
class PhoneSearchModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private data class Pending(val requestCode: Int, val promise: Promise, val batch: PhoneSearchBatch?)
  private val pending = AtomicReference<Pending?>(null)
  private val listener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      val operation = pending.get() ?: return
      if (requestCode != operation.requestCode || !pending.compareAndSet(operation, null)) return
      val promise = operation.promise
      operation.batch?.let { batch ->
        if (PhoneSearchBatch.current === batch) PhoneSearchBatch.current = null
        if (resultCode != Activity.RESULT_OK && batch.results.isEmpty()) promise.resolve(null)
        else promise.resolve(Arguments.createArray().apply { batch.results.forEach { pushMap(it) } })
        return
      }
      if (resultCode != Activity.RESULT_OK) {
        promise.resolve(null)
        return
      }
      when (requestCode) {
        REQUEST_PHONE_PREPARATION -> promise.resolve(true)
        REQUEST_PHONE_CHECK -> {
          val checks = data?.getStringArrayListExtra(SEARCH_CHECKS)
          if (checks == null) promise.reject("phone_search_result", "网页检查结果缺失。")
          else promise.resolve(Arguments.createArray().apply { checks.forEach(::pushString) })
        }
      }
    }
  }

  init { context.addActivityEventListener(listener) }

  override fun getName() = MODULE_NAME

  @ReactMethod
  fun setServiceHost(host: String) = MarketProxy.setServiceHost(host)

  @ReactMethod
  fun openListing(url: String, promise: Promise) = MarketProxy.openListing(context, url, promise)

  @ReactMethod
  fun proxySettings(command: String, argument: String, promise: Promise) =
    MarketProxy.edit(context, command, argument, promise)

  @ReactMethod
  fun schedule(server: String, token: String, enabled: Boolean, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        ScheduledSearchService.setEnabled(context, server, token, enabled)
        promise.resolve(null)
      } catch (_: Exception) {
        promise.reject("scheduled_search", "后台采集服务启动失败，请在前台重新打开应用。")
      }
    }
  }

  @ReactMethod
  fun runBatch(pages: ReadableArray, server: String, token: String, promise: Promise) {
    val batch = try {
      require(pages.size() > 0)
      val tasks = (0 until pages.size()).map { index ->
        val page = requireNotNull(pages.getMap(index))
        val url = requireNotNull(page.getString("url"))
        val id = requireNotNull(page.getString("id"))
        val site = requireNotNull(page.getString("site"))
        require(id.length in 1..255)
        PhoneTask(site, id, url, page.getBoolean(REQUIRE_YAHOO_LOGIN))
      }
      PhoneSearchBatch(tasks, server, token)
    } catch (_: Exception) {
      promise.reject("phone_search_input", "手机搜索任务或登录信息无效，请刷新后重试。")
      return
    }
    launch(REQUEST_PHONE_BATCH, promise, batch) { activity ->
      Intent(activity, PhoneSearchCheckActivity::class.java).putExtra(BATCH_ID, batch.id)
    }
  }

  @ReactMethod
  fun prepare(url: String, promise: Promise) = openPreparation(url, false, promise)

  @ReactMethod
  fun prepareVerification(url: String, promise: Promise) = openPreparation(url, true, promise)

  private fun openPreparation(url: String, verificationOnly: Boolean, promise: Promise) {
    val site = phoneSite(url)
    if (site == null || (verificationOnly && site != PhoneSite.SURUGAYA)) {
      promise.reject("phone_search_url", "搜索链接无效。")
      return
    }
    launch(REQUEST_PHONE_PREPARATION, promise) { activity ->
      Intent(activity, PhoneSearchActivity::class.java).putExtra(SEARCH_URL, url)
        .putExtra(VERIFICATION_ONLY, verificationOnly)
    }
  }

  @ReactMethod
  fun check(pages: ReadableArray, promise: Promise) {
    if (pages.size() !in 1..MAX_PHONE_CHECK_PAGES) {
      promise.reject("phone_search_url", "网页检查任务无效。")
      return
    }
    val urls = ArrayList<String>(pages.size())
    val loginRequired = BooleanArray(pages.size())
    for (index in 0 until pages.size()) {
      val page = if (pages.getType(index) == ReadableType.Map) pages.getMap(index) else null
      if (page == null || !page.hasKey("url") || page.getType("url") != ReadableType.String ||
          !page.hasKey(REQUIRE_YAHOO_LOGIN) || page.getType(REQUIRE_YAHOO_LOGIN) != ReadableType.Boolean) {
        promise.reject("phone_search_url", "网页检查任务无效。")
        return
      }
      urls.add(page.getString("url")?.takeIf { it.length <= MAX_SEARCH_URL_CHARS }.orEmpty())
      loginRequired[index] = page.getBoolean(REQUIRE_YAHOO_LOGIN)
    }
    launch(REQUEST_PHONE_CHECK, promise) { activity ->
      checkIntent(activity, urls, loginRequired)
    }
  }

  private fun checkIntent(activity: Activity, urls: ArrayList<String>, loginRequired: BooleanArray) =
    Intent(activity, PhoneSearchCheckActivity::class.java)
      .putStringArrayListExtra(SEARCH_URLS, urls)
      .putExtra(REQUIRE_YAHOO_LOGIN, loginRequired)

  private fun launch(requestCode: Int, promise: Promise, batch: PhoneSearchBatch? = null, target: (Activity) -> Intent) {
    UiThreadUtil.runOnUiThread {
      val activity = context.currentActivity
      val operation = Pending(requestCode, promise, batch)
      if (activity == null || PhoneSearchBatch.current != null || !pending.compareAndSet(null, operation)) {
        promise.reject("phone_search_unavailable", "暂时无法打开手机搜索。")
        return@runOnUiThread
      }
      PhoneSearchBatch.current = batch
      try {
        @Suppress("DEPRECATION")
        activity.startActivityForResult(target(activity), requestCode)
      } catch (error: RuntimeException) {
        pending.compareAndSet(operation, null)
        PhoneSearchBatch.current = null
        promise.reject("phone_search_start", "无法打开手机搜索页。", error)
      }
    }
  }

  override fun invalidate() {
    context.removeActivityEventListener(listener)
    val batch = pending.getAndSet(null)?.batch
    if (batch != null) UiThreadUtil.runOnUiThread {
      if (PhoneSearchBatch.current === batch) {
        batch.stop?.invoke()
        PhoneSearchBatch.current = null
      }
    }
    super.invalidate()
  }
}

class PhoneSearchPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(PhoneSearchModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

private enum class YahooProbe(val heading: String) {
  ORIGINAL("原任务入口 · 仅诊断"),
  COMPLETE("完整参数入口 · 仅诊断"),
  ENDING_SOON("结束时间排序对照 · 仅诊断"),
  KEYWORD("关键词条件对照 · 仅诊断"),
  RESTORED("恢复完整参数基线 · 仅诊断"),
}

private data class YahooComparison(val baseline: String, val target: String, val list: String, val sort: JSONObject?)

private fun diagnosticFingerprint(value: String?): String? =
  value?.takeIf { it.length == 8 && it.all { digit -> digit in '0'..'9' || digit in 'a'..'f' } }

class PhoneSearchActivity : Activity() {
  private lateinit var browser: WebView
  private lateinit var message: TextView
  private lateinit var completePreparation: Button
  private lateinit var searchCheck: Button
  private lateinit var pageMode: Button
  private lateinit var startURL: String
  private lateinit var site: PhoneSite
  private lateinit var script: String
  private var desktopMode = true
  private var verificationOnly = false
  private val pageModeKey get() = "desktop-${site.name}"
  private var layoutPage: String? = null
  private var layoutRevision = 0
  private var addressReport: String? = null
  private var structurePage: String? = null
  private val yahooListSalt by lazy { UUID.randomUUID().toString() }
  private var yahooListFingerprint: String? = null
  private var yahooPreviousSortProbe: JSONObject? = null
  private var yahooComparison: YahooComparison? = null
  private var yahooRedirectTarget: Uri? = null
  private var yahooDocumentRedirect: Uri? = null
  private var yahooProbe: YahooProbe? = null
  private val yahooProbeOnly get() = yahooProbe != null
  private var yahooProbeAwaitingCommit = false
  private var yahooSigningIn = false
  private var yahooReturnRetried = false
  private var yahooBlockedNavigation: String? = null
  private var navigation = 0
  private var loadFailed = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    startURL = intent.getStringExtra(SEARCH_URL).orEmpty()
    val selectedSite = phoneSite(startURL)
    if (selectedSite == null) {
      finish()
      return
    }
    site = selectedSite
    verificationOnly = site == PhoneSite.SURUGAYA && intent.getBooleanExtra(VERIFICATION_ONLY, false)
    desktopMode = getPreferences(MODE_PRIVATE).getBoolean(pageModeKey, true)
    script = assets.open("search-results.js").bufferedReader().use { it.readText().trim() }
    browser = WebView(this)
    val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val area = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      view.setPadding(area.left, area.top, area.right, area.bottom)
      insets
    }
    val actions = LinearLayout(this)
    actions.addView(Button(this).apply { text = "关闭"; setOnClickListener { finish() } })
    actions.addView(Button(this).apply {
      text = "回到搜索"
      setOnClickListener {
        stopStructurePicking()
        searchCheck.visibility = View.GONE
        yahooSigningIn = false
        yahooReturnRetried = false
        yahooBlockedNavigation = null
        if (yahooProbeOnly) yahooProbe = YahooProbe.ORIGINAL
        yahooComparison = null
        loadSearchPage(if (yahooProbeOnly) startURL else taskPageURL())
      }
    })
    completePreparation = Button(this).apply {
      text = "完成并复检"
      setOnClickListener {
        CookieManager.getInstance().flush()
        setResult(RESULT_OK)
        finish()
      }
    }
    actions.addView(completePreparation)
    if (!verificationOnly) {
      pageMode = Button(this).apply { setOnClickListener { choosePageMode() } }
      actions.addView(pageMode)
      showPageMode()
    }
    root.addView(actions)
    message = TextView(this).apply {
      setTextAppearance(android.R.style.TextAppearance_Material_Body1)
      setTextColor(getColor(R.color.goods_hunter_on_surface_variant))
      val padding = resources.getDimensionPixelSize(R.dimen.goods_hunter_space_12)
      setPaddingRelative(padding, 0, padding, padding)
      text = if (verificationOnly) "请在网页内完成验证，看到搜索结果后点「完成并复检」。"
        else "正在打开${site.displayName}搜索页…"
    }
    root.addView(message)
    searchCheck = Button(this).apply {
      text = "查看搜索校验"
      visibility = View.GONE
      setOnClickListener {
        if (structurePage != null) {
          stopStructurePicking()
          completePreparation.isEnabled = true
          message.text = "已取消商品结构采样。"
        } else {
          val report = listOfNotNull(yahooBlockedNavigation, addressReport).joinToString("\n\n")
          if (report.isNotEmpty()) showDiagnostic("搜索校验", report, offerStructure = canSampleStructure())
        }
      }
    }
    if (site == PhoneSite.XIANYU || site == PhoneSite.YAHOO) {
      val diagnostics = LinearLayout(this)
      diagnostics.addView(searchCheck)
      diagnostics.addView(Button(this).apply {
        text = "只读诊断"
        setOnClickListener { inspectCurrentPage() }
      })
      if (site == PhoneSite.YAHOO) diagnostics.addView(Button(this).apply {
        text = "登录 Yahoo"
        setOnClickListener {
          if (yahooProbeOnly || yahooSigningIn || !completePreparation.isEnabled) return@setOnClickListener
          yahooSigningIn = true
          yahooReturnRetried = false
          loadSearchPage(yahooSignInURL(taskPageURL()))
        }
      })
      root.addView(diagnostics)
    } else {
      root.addView(searchCheck)
    }
    root.addView(browser, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    setContentView(root)
    browser.setOnTouchListener pick@{ _, event ->
      val page = structurePage ?: return@pick false
      if (event.actionMasked == MotionEvent.ACTION_UP) {
        stopStructurePicking()
        readStructureAt(page, event.x.toDouble() / browser.width, event.y.toDouble() / browser.height)
      }
      true
    }
    configureBrowser()
    loadSearchPage(taskPageURL())
  }

  private fun taskPageURL() = phoneTaskPage(site, startURL)

  private fun choosePageMode() {
    AlertDialog.Builder(this)
      .setTitle("网页显示方式")
      .setSingleChoiceItems(arrayOf("宽屏布局", "手机版"), if (desktopMode) 0 else 1) { dialog, option ->
        dialog.dismiss()
        changePageMode(option == 0)
      }
      .setNegativeButton("取消", null)
      .show()
  }

  private fun changePageMode(desktop: Boolean) {
    if (desktop == desktopMode) return
    layoutRevision++
    desktopMode = desktop
    getPreferences(MODE_PRIVATE).edit().putBoolean(pageModeKey, desktop).apply()
    showPageMode()
    if (!desktop) setWideViewport(false)
    updatePageLayout()
  }

  private fun showPageMode() {
    pageMode.text = if (desktopMode) "宽屏" else "手机版"
  }

  private fun setWideViewport(wide: Boolean) {
    browser.settings.apply {
      useWideViewPort = wide
      loadWithOverviewMode = wide
      builtInZoomControls = wide
    }
  }

  private fun resetPageLayout() {
    layoutRevision++
    layoutPage = null
    setWideViewport(false)
  }

  private fun updatePageLayout(retries: Int = 8) {
    val page = layoutPage ?: return
    if (isFinishing || isDestroyed || browser.url != page || loadFailed || yahooProbeOnly || yahooSigningIn) return
    val revision = ++layoutRevision
    val desktop = desktopMode
    val sample = JSONObject().put("kind", "page-layout").put("url", page).put("desktop", desktop)
    fun stillCurrent() = !isFinishing && !isDestroyed && revision == layoutRevision &&
      !loadFailed && !yahooProbeOnly && !yahooSigningIn && browser.url == page
    browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$sample,\"${site.name}\")") { raw ->
      if (!stillCurrent()) return@evaluateJavascript
      val status = decodeDiagnosticReply(raw)?.optString("status")
      setWideViewport(desktop && status == "layout-wide")
      if (desktop && status == "layout-waiting" && retries > 0) {
        browser.postDelayed({ if (stillCurrent()) updatePageLayout(retries - 1) }, 500)
      }
    }
  }

  private fun loadSearchPage(url: String) {
    yahooRedirectTarget = null
    yahooDocumentRedirect = null
    yahooProbeAwaitingCommit = yahooProbeOnly
    MarketProxy.ready(this) { ready ->
      if (isFinishing || isDestroyed) return@ready
      if (ready) browser.loadUrl(url) else message.text = "代理启动失败，请检查手机代理设置。"
    }
  }

  private fun blockYahooNavigation(url: Uri, redirect: Boolean) {
    yahooBlockedNavigation = yahooNavigationReport(url, yahooSigningIn, redirect)
    message.text = "Yahoo 网页跳转已拦截，点「查看搜索校验」了解原因。"
    searchCheck.visibility = View.VISIBLE
  }

  private fun configureBrowser() {
    browser.configurePhoneSearchSettings()
    browser.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return false
        val url = request.url
        if (site == PhoneSite.YAHOO) {
          // Android reports redirect destinations on main-frame navigations.
          yahooRedirectTarget = url.takeIf {
            request.isRedirect && (site.searchPage(it) || yahooAlternatePath(site, it) != null)
          }
          if (yahooSignInPage(url, yahooSigningIn)) {
            yahooSigningIn = true
            return false
          }
          if (yahooAuctionReturn(url)) return false
          blockYahooNavigation(url, request.isRedirect)
          return true
        }
        if (site.allowedPage(url)) return false
        message.text = "该链接会离开${site.displayName}，可返回任务使用「去原站搜索」。"
        return true
      }

      override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
        // A verification page can navigate repeatedly at the task URL. Leave its viewport
        // and toolbar stable until the user explicitly requests a separate recheck.
        if (verificationOnly) return
        navigation++
        resetPageLayout()
        yahooDocumentRedirect = null
        yahooBlockedNavigation = null
        if (site == PhoneSite.YAHOO && yahooSignInPage(Uri.parse(url), yahooSigningIn)) yahooSigningIn = true
        stopStructurePicking()
        loadFailed = false
        addressReport = null
        searchCheck.visibility = View.GONE
        message.text = "正在加载页面…"
        completePreparation.isEnabled = true
        if (site == PhoneSite.YAHOO) {
          val page = Uri.parse(url)
          if (!yahooAuctionReturn(page) && !yahooSignInPage(page, yahooSigningIn)) {
            view.stopLoading()
            blockYahooNavigation(page, redirect = false)
          }
        }
      }

      override fun onPageCommitVisible(view: WebView, url: String) {
        if (site == PhoneSite.YAHOO) {
          yahooDocumentRedirect = yahooRedirectTarget?.takeIf { it.toString() == url }
          yahooRedirectTarget = null
          yahooProbeAwaitingCommit = false
        }
      }

      override fun onPageFinished(view: WebView, url: String) {
        if (verificationOnly || isFinishing || loadFailed || url != view.url || !completePreparation.isEnabled) return
        if (site == PhoneSite.YAHOO) {
          if (yahooBlockedNavigation != null) return
          val page = Uri.parse(url)
          if (yahooSignInPage(page, yahooSigningIn)) {
            message.text = "请在 Yahoo 网页内完成登录和追加认证，再点「完成并复检」。"
            return
          }
          if (yahooSigningIn && yahooAuctionReturn(page)) {
            yahooSigningIn = false
            if (!yahooProbeOnly && !matchesSavedSearch(url) && !yahooReturnRetried) {
              yahooReturnRetried = true
              message.text = "Yahoo 已返回拍卖站，正在恢复原任务…"
              loadSearchPage(taskPageURL())
              return
            }
          }
          if (matchesSavedSearch(url)) yahooReturnRetried = false
        }
        if (site.isMandarakeHomepage(Uri.parse(url))) {
          message.text = "Mandarake 将搜索请求跳回了官网首页。可点「回到搜索」重试。"
          return
        }
        if (!yahooProbeOnly && !matchesSavedSearch(url)) {
          if (site.isSignInPage(Uri.parse(url))) message.text = "完成网页登录后，点「完成并复检」。"
          else showPageMismatch(url)
          return
        }
        if (!yahooProbeOnly) {
          layoutPage = url
          if (desktopMode) updatePageLayout()
        }
        addressReport = searchCheckReport(site, startURL, url)
        searchCheck.visibility = View.VISIBLE
        message.text = if (yahooProbeOnly) "当前页面仅供诊断。点「只读诊断」查看结果，关闭后可重新打开原任务。"
          else "完成网页登录或验证后，点「完成并复检」。"
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) failLoading()
      }

      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (!request.isForMainFrame) return
        if (isCloudflareChallenge(response.responseHeaders)) {
          if (!verificationOnly) failLoading("请在网页内完成 Cloudflare 人工验证，再点「完成并复检」。")
          return
        }
        when (response.statusCode) {
          401, 403 -> failLoading("若网页要求验证或登录，请先完成。通过后若未回到结果页，可点「回到搜索」。")
          else -> failLoading()
        }
      }
    }
  }

  private fun failLoading(reason: String = "${site.displayName}页面加载失败，可点「回到搜索」重试。") {
    loadFailed = true
    if (!verificationOnly) resetPageLayout()
    if (structurePage != null) {
      stopStructurePicking()
      completePreparation.isEnabled = true
    }
    searchCheck.visibility = View.GONE
    message.text = reason
  }

  private fun showDiagnostic(
    title: String, report: String, offerStructure: Boolean = false, compareYahooRoute: Pair<String, () -> Unit>? = null,
  ) {
    val dialog = AlertDialog.Builder(this)
      .setTitle(title)
      .setMessage(report)
      .setNeutralButton("复制诊断") { _, _ ->
        getSystemService(ClipboardManager::class.java)
          .setPrimaryClip(ClipData.newPlainText(title, report))
      }
      .setPositiveButton("关闭", null)
    if (compareYahooRoute != null) {
      dialog.setNegativeButton(compareYahooRoute.first) { _, _ -> compareYahooRoute.second() }
    } else if (offerStructure) {
      dialog.setNegativeButton("采样商品结构") { _, _ -> startStructurePicking() }
    }
    dialog.show()
  }

  private fun inspectCurrentPage() {
    if (loadFailed) return
    val page = browser.url
    if (page == null || page.length > MAX_SEARCH_URL_CHARS || yahooProbeAwaitingCommit || !completePreparation.isEnabled) {
      message.text = "请等当前任务的网页加载完成后再检查。"
      return
    }
    if (site == PhoneSite.YAHOO) {
      val actual = Uri.parse(page)
      if (!site.searchPage(actual) && yahooAlternatePath(site, actual) == null) {
        message.text = "请回到雅虎拍卖的搜索结果页。"
        return
      }
      readYahooResultState(page)
    } else if (site == PhoneSite.XIANYU && matchesSavedSearch(page)) {
      readXianyuTitleLengths(page)
    } else {
      message.text = "请回到当前任务的第一页。"
    }
  }

  private fun readYahooResultState(page: String) {
    val expected = Uri.parse(startURL)
    val baseline = yahooComparison
    val probeMode = yahooProbe
    val requested = yahooExpectedConditions(startURL)
    val sample = JSONObject().put("url", page).put("kind", "yahoo-result-state").put("expected", requested)
      .put("listSalt", yahooListSalt)
      .put("previousList", if (baseline != null) baseline.list else yahooListFingerprint)
      .put("previousSortProbe", if (baseline != null) baseline.sort else yahooPreviousSortProbe)
    val generation = navigation
    val priorMessage = message.text
    val actual = Uri.parse(page)
    fun stillAtSample() = !isFinishing && !isDestroyed && browser.url == page && navigation == generation && !loadFailed
    val redirect = yahooDocumentRedirect ?: yahooRedirectTarget?.takeIf { it.toString() == page }
    val address = buildString {
      appendLine(probeMode?.heading ?: "原任务入口")
      append(yahooReadOnlyReport(expected, actual))
      if (baseline != null) {
        val (heading, target) = when (probeMode) {
          YahooProbe.ENDING_SOON -> "与结束时间对照请求核对" to baseline.target
          YahooProbe.KEYWORD -> "与关键词条件对照请求核对" to baseline.target
          else -> "与恢复基线请求核对" to baseline.baseline
        }
        val matches = yahooProbeAddressMatches(Uri.parse(target), actual)
        appendLine(heading + "　" + if (matches) "路径及所有参数匹配" else "路径或参数有变化")
      }
      appendLine(yahooOriginalAddressReport(expected, page, browser.originalUrl))
      if (redirect == null) {
        append("主文档重定向目标　未观察到对应当前页的回调")
      } else {
        appendLine(if (redirect.toString() == page) {
          "主文档重定向目标　与当前地址对应"
        } else {
          "主文档重定向目标　对应已加载文档，与当前地址不同"
        })
        append(yahooParameterSummary(expected, redirect) ?: "参数无效")
      }
    }
    val unknown = "与当前列表绑定的站方状态　未知\n实际排序　未知 · va 对应条件　未知"
    completePreparation.isEnabled = false
    message.text = "正在查看当前结果页的请求记录…"
    try {
      browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$sample,\"${site.name}\")") { raw ->
        if (isFinishing || isDestroyed || navigation != generation) return@evaluateJavascript
        completePreparation.isEnabled = true
        if (loadFailed) return@evaluateJavascript
        if (browser.url != page) {
          message.text = "页面已变化，请等列表加载后重新检查。"
          return@evaluateJavascript
        }
        val result = decodeDiagnosticReply(raw)
        val payload = result?.optJSONObject("payload")
        val fingerprint = diagnosticFingerprint(payload?.optString("listFingerprint"))
        val sortProbe = payload?.optJSONObject("inlineState")?.optJSONObject("sortProbe")
        val sortLocation = diagnosticFingerprint(sortProbe?.optString("location"))
        val sortFingerprint = diagnosticFingerprint(sortProbe?.optString("fingerprint"))
        val sortSnapshot = if (sortProbe?.optString("state") == "observed" && sortLocation != null && sortFingerprint != null) {
          JSONObject().put("location", sortLocation).put("fingerprint", sortFingerprint)
        } else {
          null
        }
        val detail = when (result?.optString("status")) {
          "verification" -> "请在网页内完成站点验证后再检查。\n$unknown"
          "sample-loading", "sample-page-changed" -> "请等列表加载后再检查。\n$unknown"
          "yahoo-result-state" -> payload?.let {
            yahooListFingerprint = fingerprint
            yahooPreviousSortProbe = sortSnapshot
            yahooResultStateSummary(it)
          }
          else -> null
        }
        message.text = priorMessage
        val visibleResults = result?.optString("status") == "yahoo-result-state" && payload?.optBoolean("visibleResults") == true
        val action: Pair<String, () -> Unit>? = when (probeMode) {
          YahooProbe.ENDING_SOON, YahooProbe.KEYWORD -> baseline?.let {
            "恢复完整参数基线" to { if (stillAtSample()) openYahooProbe(YahooProbe.RESTORED, it.baseline) }
          }
          YahooProbe.COMPLETE, YahooProbe.RESTORED -> {
            if (!visibleResults || fingerprint == null) null else
              offerYahooControl(expected, actual, fingerprint, sortSnapshot, ::stillAtSample)
          }
          else -> when {
            !visibleResults -> null
            matchesSavedSearch(page) -> fingerprint?.let { offerYahooControl(expected, actual, it, sortSnapshot, ::stillAtSample) }
            else -> yahooCompleteParametersTarget(expected, actual)?.let { target ->
              "核对完整参数入口" to { if (stillAtSample()) openYahooProbe(YahooProbe.COMPLETE, target) }
            }
          }
        }
        showDiagnostic("雅虎拍卖只读诊断", "$address\n\n" + (detail ?: unknown), compareYahooRoute = action)
      }
    } catch (_: RuntimeException) {
      completePreparation.isEnabled = true
      message.text = priorMessage
      showDiagnostic("雅虎拍卖只读诊断", "$address\n\n$unknown")
    }
  }

  private fun offerYahooControl(
    expected: Uri, actual: Uri, fingerprint: String, sort: JSONObject?, canNavigate: () -> Boolean,
  ): Pair<String, () -> Unit>? {
    val end = yahooControlTarget(expected, actual, mapOf("s1" to "end", "o1" to "a")) ?: return null
    val keyword = yahooResultPath(actual)?.keyword ?: return null
    val marker = "zzgh" + UUID.randomUUID().toString().replace("-", "").take(16)
    val changedKeyword = yahooControlTarget(expected, actual, mapOf("va" to "$keyword $marker")) ?: return null
    val controls = listOf(YahooProbe.ENDING_SOON to end, YahooProbe.KEYWORD to changedKeyword)
    return "选择只读对照" to {
      if (canNavigate()) {
        AlertDialog.Builder(this).setTitle("选择只读对照")
          .setItems(arrayOf("对照剩余时间", "对照关键词条件")) { _, index ->
            if (canNavigate()) {
              val (mode, target) = controls[index]
              yahooComparison = YahooComparison(actual.toString(), target, fingerprint, sort)
              openYahooProbe(mode, target)
            }
          }.show()
      }
    }
  }

  private fun openYahooProbe(mode: YahooProbe, target: String) {
    yahooProbe = mode
    if (mode == YahooProbe.COMPLETE) yahooComparison = null
    completePreparation.visibility = View.GONE
    loadSearchPage(target)
  }

  private fun readXianyuTitleLengths(page: String) {
    val sample = JSONObject().put("url", page).put("kind", "xianyu-title-lengths")
    val generation = navigation
    completePreparation.isEnabled = false
    message.text = "正在检查当前页标题长度…"
    try {
      browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$sample,\"${site.name}\")") { raw ->
        if (isFinishing || isDestroyed || navigation != generation) return@evaluateJavascript
        completePreparation.isEnabled = true
        if (loadFailed || browser.url != page) {
          message.text = "页面已变化，请在当前任务的第一页重新检查。"
          return@evaluateJavascript
        }
        val result = decodeDiagnosticReply(raw)
        val status = result?.optString("status").orEmpty()
        val payload = result?.optJSONObject("payload")
        val longest = payload?.optInt("longestCodePoints", -1) ?: -1
        val over255 = payload?.optInt("over255", -1) ?: -1
        if (status == "xianyu-title-lengths" && longest >= 0 && over255 in 0..120) {
          message.text = "当前页只读诊断已完成。"
          showDiagnostic("闲鱼当前页标题长度", "最长标题 Unicode 码点数　$longest\n超过 255 的件数　$over255")
        } else {
          message.text = extractionFailures[status] ?: "无法读取当前页标题长度。"
        }
      }
    } catch (_: RuntimeException) {
      completePreparation.isEnabled = true
      message.text = "无法读取当前页标题长度。"
    }
  }

  private fun canSampleStructure(): Boolean =
    !yahooProbeOnly && !loadFailed && completePreparation.isEnabled && browser.url?.let(::matchesSavedSearch) == true

  private fun startStructurePicking() {
    val page = browser.url ?: return
    if (!canSampleStructure()) return
    structurePage = page
    completePreparation.isEnabled = false
    searchCheck.text = "取消结构采样"
    message.text = "请轻点一件可见商品的标题。"
  }

  private fun stopStructurePicking() {
    structurePage = null
    searchCheck.text = "查看搜索校验"
  }

  private fun readStructureAt(page: String, x: Double, y: Double) {
    if (loadFailed || browser.url != page || !matchesSavedSearch(page) || x !in 0.0..1.0 || y !in 0.0..1.0) {
      completePreparation.isEnabled = true
      message.text = "请在当前任务的商品列表上采样。"
      return
    }
    val point = JSONObject().put("url", page).put("x", x).put("y", y)
    val generation = navigation
    message.text = "正在读取商品结构…"
    try {
      browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$point,\"${site.name}\")") { raw ->
        if (isFinishing || isDestroyed || navigation != generation) return@evaluateJavascript
        completePreparation.isEnabled = true
        if (loadFailed || browser.url != page) {
          message.text = "页面已变化，请在商品列表重新采样。"
          return@evaluateJavascript
        }
        val result = decodeDiagnosticReply(raw)
        val status = result?.optString("status")
        val report = result?.optJSONObject("payload")
        if (status == "structure" && report != null) {
          message.text = "商品结构已采样。"
          showDiagnostic("商品结构采样", structureSummary(report))
        } else {
          message.text = when (status) {
            "verification" -> "完成站点验证后可采样。"
            "sample-page-changed" -> "页面已变化，请在商品列表重新采样。"
            "sample-miss" -> "请点选商品列表里的可见标题。"
            else -> "无法读取商品结构，可重新采样。"
          }
        }
      }
    } catch (_: RuntimeException) {
      completePreparation.isEnabled = true
      message.text = "无法读取商品结构，可重新采样。"
    }
  }

  private fun showPageMismatch(url: String) {
    addressReport = searchCheckReport(site, startURL, url)
    searchCheck.visibility = View.VISIBLE
    message.text = if (url.length <= MAX_SEARCH_URL_CHARS && site.searchPage(Uri.parse(url))) {
      "当前搜索条件与任务不一致，请点「回到搜索」。"
    } else {
      "网页地址未通过任务校验，请点「查看搜索校验」。"
    }
  }

  private fun matchesSavedSearch(url: String) = matchesPhoneTask(site, startURL, url)

  override fun onDestroy() {
    navigation++
    if (::browser.isInitialized) {
      (browser.parent as? ViewGroup)?.removeView(browser)
      browser.stopLoading()
      browser.destroy()
    }
    super.onDestroy()
  }
}
