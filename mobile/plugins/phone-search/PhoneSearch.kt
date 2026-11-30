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
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.ViewManager
import java.net.URLDecoder
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject
import org.json.JSONTokener

private const val REQUEST_PHONE_SEARCH = 7416
private const val MAX_SEARCH_URL_CHARS = 4096
private const val MAX_RESULT_CHARS = 150_000
private const val MAX_EXTRACTION_REPLY_CHARS = MAX_RESULT_CHARS * 2 + 2048
private const val MAX_STRUCTURE_REPLY_CHARS = 8192
private const val MAX_LINK_DIAGNOSTICS = 6
private const val SEARCH_URL = "searchUrl"
private const val PAGE_URL = "pageUrl"
private const val ITEMS = "items"
private const val DIAGNOSTIC_REPORT = "diagnosticReport"
private const val MODULE_NAME = "GoodsHunterPhoneSearch"

private enum class PhoneSite(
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

  fun allowedPage(url: Uri) = url.scheme == "https" && url.userInfo == null && (url.port == -1 || url.port == 443) &&
    (url.host == searchHost || url.host?.let(navigationHosts::contains) == true)

  fun searchPage(url: Uri): Boolean {
    if (!allowedPage(url) || url.host != searchHost) return false
    val path = url.encodedPath?.trimEnd('/') ?: return false
    if (this != YAHOO_FLEAMARKET) return path == searchPath
    val prefix = "$searchPath/"
    val keyword = path.removePrefix(prefix)
    return path.startsWith(prefix) && keyword.isNotEmpty() && '/' !in keyword
  }
}

private fun sameSearchPath(expected: Uri, actual: Uri) =
  expected.encodedPath?.trimEnd('/') == actual.encodedPath?.trimEnd('/')

private fun phoneSite(url: String): PhoneSite? {
  if (url.length > MAX_SEARCH_URL_CHARS) return null
  val uri = Uri.parse(url)
  return PhoneSite.entries.firstOrNull { it.searchPage(uri) }
}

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

private fun searchCheckParameters(site: PhoneSite, url: Uri): Map<String, List<EncodedSearchField>> =
  url.encodedQuery.orEmpty().splitToSequence('&').mapNotNull { field ->
    val encodedKey = field.substringBefore('=')
    val key = decodeQueryComponent(encodedKey)
    if (key == null || key !in site.searchCheckLabels) null else key to EncodedSearchField(encodedKey, field.substringAfter('=', ""))
  }.groupBy({ it.first }, { it.second })

private fun searchCheckReport(site: PhoneSite, startURL: String, pageURL: String): String = buildString {
  appendLine("页面加载完成 · App 内网页")
  appendLine("地址长度　任务 ${startURL.length} · 页面 ${pageURL.length}")
  if (pageURL.length > MAX_SEARCH_URL_CHARS) {
    append("未通过：页面地址超过 ${MAX_SEARCH_URL_CHARS} 字符")
    return@buildString
  }
  val expected = Uri.parse(startURL)
  val actual = Uri.parse(pageURL)
  if (!site.searchPage(actual)) {
    append("未通过：页面来源或路径不符")
    return@buildString
  }
  if (!sameSearchPath(expected, actual)) {
    append("未通过：关键词路径与任务不一致")
    return@buildString
  }

  val expectedFields = searchCheckParameters(site, expected)
  val actualFields = searchCheckParameters(site, actual)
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
  "no-cards" to "未匹配到可见商品卡片",
  "too-many-cards" to "可见商品卡片超过上限",
  "invalid-cards" to "商品名称或详情链接无效",
  "invalid-prices" to "未读取到有效的商品价格",
  "invalid-search-state" to "结果页状态或页码与当前任务不一致",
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

private fun extractionSummary(outcome: String, report: JSONObject?): String = buildString {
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
  appendLine("名称无效　${count("invalidNames")} · 详情链接无效 ${count("invalidLinks")}")
  if (report?.has("invalidPrices") == true) appendLine("价格无效　${count("invalidPrices")}")
  if (report?.has("skippedCards") == true) appendLine("已略过卡片　${count("skippedCards")}")
  append("商品回包字符数　${count("payloadChars")} · 上限 $MAX_RESULT_CHARS")
  appendRejectedLinks(report)
}

private fun structureSummary(report: JSONObject): String = buildString {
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

@ReactModule(name = MODULE_NAME)
class PhoneSearchModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val pending = AtomicReference<Promise?>(null)
  private val listener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != REQUEST_PHONE_SEARCH) return
      val promise = pending.getAndSet(null) ?: return
      if (resultCode != Activity.RESULT_OK || data == null) {
        promise.resolve(null)
        return
      }
      promise.resolve(Arguments.createMap().apply {
        putString(PAGE_URL, data.getStringExtra(PAGE_URL))
        putString(ITEMS, data.getStringExtra(ITEMS))
        putString(DIAGNOSTIC_REPORT, data.getStringExtra(DIAGNOSTIC_REPORT))
      })
    }
  }

  init { context.addActivityEventListener(listener) }

  override fun getName() = MODULE_NAME

  @ReactMethod
  fun search(url: String, promise: Promise) {
    val site = phoneSite(url)
    if (site == null) {
      promise.reject("phone_search_url", "搜索链接无效。")
      return
    }
    UiThreadUtil.runOnUiThread {
      val activity = context.currentActivity
      if (activity == null || !pending.compareAndSet(null, promise)) {
        promise.reject("phone_search_unavailable", "暂时无法打开手机搜索。")
        return@runOnUiThread
      }
      try {
        val intent = Intent(activity, PhoneSearchActivity::class.java).putExtra(SEARCH_URL, url)
        @Suppress("DEPRECATION")
        activity.startActivityForResult(intent, REQUEST_PHONE_SEARCH)
      } catch (error: RuntimeException) {
        pending.compareAndSet(promise, null)
        promise.reject("phone_search_start", "无法打开${site.displayName}搜索页。", error)
      }
    }
  }

  override fun invalidate() {
    context.removeActivityEventListener(listener)
    pending.set(null)
    super.invalidate()
  }
}

class PhoneSearchPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(PhoneSearchModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

class PhoneSearchActivity : Activity() {
  private lateinit var browser: WebView
  private lateinit var message: TextView
  private lateinit var extract: Button
  private lateinit var searchCheck: Button
  private lateinit var startURL: String
  private lateinit var site: PhoneSite
  private lateinit var script: String
  private var addressReport: String? = null
  private var latestExtraction: String? = null
  private var structurePage: String? = null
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
        browser.loadUrl(startURL)
      }
    })
    extract = Button(this).apply {
      text = "提取本页"
      setOnClickListener { capture() }
    }
    actions.addView(extract)
    root.addView(actions)
    message = TextView(this).apply { text = "正在打开${site.displayName}搜索页…" }
    root.addView(message)
    searchCheck = Button(this).apply {
      text = "查看搜索校验"
      visibility = View.GONE
      setOnClickListener {
        if (structurePage != null) {
          stopStructurePicking()
          extract.isEnabled = true
          message.text = "已取消商品结构采样。"
        } else {
          val report = listOfNotNull(latestExtraction, addressReport).joinToString("\n\n")
          if (report.isNotEmpty()) showDiagnostic("搜索校验", report, offerStructure = canSampleStructure())
        }
      }
    }
    root.addView(searchCheck)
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
    browser.loadUrl(startURL)
  }

  @Suppress("SetJavaScriptEnabled")
  private fun configureBrowser() {
    browser.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
    }
    browser.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame || site.allowedPage(request.url)) return false
        message.text = "该链接会离开${site.displayName}，可返回任务使用「去原站搜索」。"
        return true
      }

      override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
        navigation++
        stopStructurePicking()
        loadFailed = false
        addressReport = null
        latestExtraction = null
        searchCheck.visibility = View.GONE
        message.text = "正在加载页面…"
        extract.isEnabled = true
      }

      override fun onPageFinished(view: WebView, url: String) {
        if (isFinishing || loadFailed || url != view.url || !extract.isEnabled) return
        addressReport = searchCheckReport(site, startURL, url)
        searchCheck.visibility = View.VISIBLE
        if (!matchesSavedSearch(url)) {
          showPageMismatch(url)
          return
        }
        message.text = "可先完成网页验证或登录。看到搜索结果后，点「提取本页」。"
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) failLoading()
      }

      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (!request.isForMainFrame) return
        when (response.statusCode) {
          401, 403 -> failLoading("若网页要求验证或登录，请完成后点「回到搜索」。")
          else -> failLoading()
        }
      }
    }
  }

  private fun failLoading(reason: String = "${site.displayName}页面加载失败，可点「回到搜索」重试。") {
    loadFailed = true
    if (structurePage != null) {
      stopStructurePicking()
      extract.isEnabled = true
    }
    searchCheck.visibility = View.GONE
    message.text = reason
  }

  private fun showDiagnostic(title: String, report: String, offerStructure: Boolean = false) {
    val dialog = AlertDialog.Builder(this)
      .setTitle(title)
      .setMessage(report)
      .setNeutralButton("复制诊断") { _, _ ->
        getSystemService(ClipboardManager::class.java)
          .setPrimaryClip(ClipData.newPlainText(title, report))
      }
      .setPositiveButton("关闭", null)
    if (offerStructure) dialog.setNegativeButton("采样商品结构") { _, _ -> startStructurePicking() }
    dialog.show()
  }

  private fun canSampleStructure(): Boolean =
    !loadFailed && extract.isEnabled && browser.url?.let(::matchesSavedSearch) == true

  private fun startStructurePicking() {
    val page = browser.url ?: return
    if (!canSampleStructure()) return
    structurePage = page
    extract.isEnabled = false
    searchCheck.text = "取消结构采样"
    message.text = "请轻点一件可见商品的标题。"
  }

  private fun stopStructurePicking() {
    structurePage = null
    searchCheck.text = "查看搜索校验"
  }

  private fun readStructureAt(page: String, x: Double, y: Double) {
    if (loadFailed || browser.url != page || !matchesSavedSearch(page) || x !in 0.0..1.0 || y !in 0.0..1.0) {
      extract.isEnabled = true
      message.text = "请在当前任务的商品列表上采样。"
      return
    }
    val point = JSONObject().put("url", page).put("x", x).put("y", y)
    val generation = navigation
    message.text = "正在读取商品结构…"
    try {
      browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$point,\"${site.name}\")") { raw ->
        if (isFinishing || isDestroyed || navigation != generation) return@evaluateJavascript
        extract.isEnabled = true
        if (loadFailed || browser.url != page) {
          message.text = "页面已变化，请在商品列表重新采样。"
          return@evaluateJavascript
        }
        val result = decodeScriptText(raw)?.takeIf { it.length <= MAX_STRUCTURE_REPLY_CHARS }
          ?.let { runCatching { JSONObject(it) }.getOrNull() }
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
      extract.isEnabled = true
      message.text = "无法读取商品结构，可重新采样。"
    }
  }

  private fun showPageMismatch(url: String) {
    message.text = if (site.searchPage(Uri.parse(url))) {
      "当前搜索条件与任务不一致，请点「回到搜索」。"
    } else {
      "请在网页内完成验证或登录，再点「回到搜索」。"
    }
  }

  private fun matchesSavedSearch(url: String): Boolean {
    if (url.length > MAX_SEARCH_URL_CHARS) return false
    val current = Uri.parse(url)
    if (!site.searchPage(current)) return false
    val expected = Uri.parse(startURL)
    return sameSearchPath(expected, current) && site.searchDefaults.keys.none { searchMismatch(site, expected, current, it) != null }
  }

  private fun recordExtractionFailure(outcome: String, report: JSONObject? = null) {
    latestExtraction = "${extractionSummary(outcome, report)}\n上传　未发起"
    searchCheck.visibility = View.VISIBLE
  }

  private fun showReadFailure(outcome: String, report: JSONObject? = null) {
    recordExtractionFailure(outcome, report)
    message.text = "$outcome。点「查看搜索校验」复制诊断。"
  }

  private fun capture() {
    latestExtraction = null
    val url = browser.url
    if (url == null || url == "about:blank") {
      message.text = "请等搜索页显示后再提取。"
      recordExtractionFailure("搜索页尚未加载")
      return
    }
    if (!matchesSavedSearch(url)) {
      showPageMismatch(url)
      recordExtractionFailure("提取前的网页地址校验失败")
      return
    }
    extract.isEnabled = false
    message.text = "正在读取商品…"
    val generation = navigation
    try {
      browser.evaluateJavascript("$script($MAX_RESULT_CHARS,null,\"${site.name}\")") { raw ->
        if (isFinishing || isDestroyed || navigation != generation) return@evaluateJavascript
        extract.isEnabled = true
        val current = browser.url.orEmpty()
        if (!matchesSavedSearch(current)) {
          showPageMismatch(current)
          recordExtractionFailure("读取后的网页地址校验失败")
          return@evaluateJavascript
        }
        finishCapture(raw)
      }
    } catch (_: RuntimeException) {
      extract.isEnabled = true
      showReadFailure("无法执行读取脚本")
    }
  }

  private fun finishCapture(raw: String?) {
    val text = decodeScriptText(raw)
    if (text == null) {
      showReadFailure("脚本未返回可读结果")
      return
    }
    if (text.length > MAX_EXTRACTION_REPLY_CHARS) {
      showReadFailure("脚本回包超过长度上限（${text.length} 字符）")
      return
    }
    val reply = runCatching { JSONObject(text) }.getOrNull()
    val report = reply?.optJSONObject("report")
    val status = reply?.optString("status").orEmpty()
    if (status != "ready" || report == null) {
      showReadFailure(extractionFailures[status] ?: "脚本回包格式无效", report)
      return
    }
    val data = reply?.opt("payload") as? String
    if (data != null && data.length > MAX_RESULT_CHARS) {
      showReadFailure("商品回包超过长度上限（${data.length} 字符）", report)
      return
    }
    val payload = data?.let { runCatching { JSONObject(it) }.getOrNull() }
    val items = payload?.optJSONArray(ITEMS)
    if (payload == null || items == null) {
      showReadFailure("商品回包格式无效", report)
      return
    }
    val documentURL = payload.optString(PAGE_URL)
    if (!matchesSavedSearch(documentURL)) {
      showPageMismatch(documentURL)
      recordExtractionFailure("读取到的文档地址校验失败", report)
      return
    }
    setResult(RESULT_OK, Intent()
      .putExtra(PAGE_URL, if (site == PhoneSite.SURUGAYA) startURL else documentURL)
      .putExtra(ITEMS, items.toString())
      .putExtra(DIAGNOSTIC_REPORT, extractionSummary("读取通过 · ${items.length()} 件", report)))
    finish()
  }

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
