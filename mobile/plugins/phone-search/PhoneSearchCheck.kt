package com.honmameiko.goodshunter

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

private const val CHECK_TIMEOUT_MS = 18_000L
private const val CHECK_POLL_MS = 500L
private const val YAHOO_ACCOUNT_URL = "https://auctions.yahoo.co.jp/my"
private val mismatchedResult = setOf("invalid-search-state", "yahoo-applied-task-condition", "yahoo-applied-query", "yahoo-applied-sort")
private val unreadableResult = setOf("invalid-cards", "invalid-prices", "too-many-cards", "too-large", "script-error")

class PhoneSearchCheckActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private lateinit var container: FrameLayout
  private lateinit var progress: TextView
  private lateinit var script: String
  private lateinit var urls: List<String>
  private var batch: PhoneSearchBatch? = null
  private var started = false
  private val checks = ArrayList<String>()
  private var current: PageCheck? = null
  private var yahooAccountStatus: String? = null

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val id = intent.getStringExtra(BATCH_ID)
    if (id != null) {
      val run = PhoneSearchBatch.current
      if (run == null || run.id != id) {
        finish()
        return
      }
      batch = run
      run.stop = { finish() }
      urls = run.tasks.map { it.url }
    } else {
      urls = intent.getStringArrayListExtra(SEARCH_URLS).orEmpty().take(MAX_PHONE_CHECK_PAGES)
      checks.addAll(state?.getStringArrayList(SEARCH_CHECKS).orEmpty())
    }
    script = assets.open("search-results.js").bufferedReader().use { it.readText().trim() }
    container = FrameLayout(this)
    val panel = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      isClickable = true
      setBackgroundColor(getColor(R.color.goods_hunter_surface))
    }
    ViewCompat.setOnApplyWindowInsetsListener(panel) { view, insets ->
      val area = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val padding = resources.getDimensionPixelSize(R.dimen.goods_hunter_space_12)
      view.setPadding(area.left + padding, area.top, area.right + padding, area.bottom)
      insets
    }
    panel.addView(ProgressBar(this))
    progress = TextView(this).apply {
      gravity = Gravity.CENTER
      accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
      setTextAppearance(android.R.style.TextAppearance_Material_Title)
      setTextColor(getColor(R.color.goods_hunter_on_surface))
    }
    panel.addView(progress)
    panel.addView(Button(this).apply {
      text = "停止本轮"
      setOnClickListener { finish() }
    })
    container.addView(panel, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    setContentView(container)
  }

  override fun onResume() {
    super.onResume()
    if (started || isFinishing) return
    started = true
    batch?.let { run ->
      val service = Intent(this, PhoneSearchService::class.java).putExtra(BATCH_ID, run.id)
      // A visible activity starts the service. No further activity launches are needed between tasks.
      runCatching { startService(service) }.onFailure {
        android.widget.Toast.makeText(this, "系统限制后台运行，请保持搜索页打开。", android.widget.Toast.LENGTH_LONG).show()
      }
    }
    MarketProxy.ready(this) { ready ->
      if (isFinishing || isDestroyed) return@ready
      if (ready) nextPage() else {
        android.widget.Toast.makeText(this, "代理启动失败，请检查手机代理设置。", android.widget.Toast.LENGTH_LONG).show()
        finish()
      }
    }
  }

  override fun onSaveInstanceState(state: Bundle) {
    state.putStringArrayList(SEARCH_CHECKS, ArrayList(checks))
    super.onSaveInstanceState(state)
  }

  private fun nextPage() {
    if (isFinishing || isDestroyed) return
    val run = batch
    val index = run?.results?.size ?: checks.size
    val url = urls.getOrNull(index)
    if (url == null) {
      if (run == null) setResult(RESULT_OK, Intent().putStringArrayListExtra(SEARCH_CHECKS, checks))
      else setResult(RESULT_OK)
      finish()
      return
    }
    val task = run?.tasks?.get(index)
    val site = phoneSite(url)?.takeIf { task == null || it.name.replace("_", "").equals(task.site, ignoreCase = true) }
    val requiresYahooLogin = task?.requiresYahooLogin
      ?: intent.getBooleanArrayExtra(REQUIRE_YAHOO_LOGIN)?.getOrNull(index) ?: false
    val accountBlocker = yahooAccountStatus?.takeIf { site == PhoneSite.YAHOO && requiresYahooLogin && it != "ready" }
    if (site == null || accountBlocker != null) {
      val status = accountBlocker ?: "invalid-url"
      if (run != null) run.results.add(PhoneSearchBatch.outcome(status)) else checks.add(status)
      handler.post(::nextPage)
      return
    }
    val action = if (run == null) "正在复检" else "正在检查并提取"
    progress.text = "$action ${site.displayName}\n${index + 1} / ${urls.size}"
    val check = PageCheck(container, script, site, url, requiresYahooLogin, skipAccount = yahooAccountStatus == "ready",
      extract = run != null, accountResult = { yahooAccountStatus = it }) { status, capture ->
      if (isFinishing || isDestroyed) return@PageCheck
      current = null
      if (status == "ready") CollectionAlerts.resolved(this, site, url)
      if (run == null) {
        checks.add(status)
      } else if (capture == null) {
        run.results.add(PhoneSearchBatch.outcome(status))
      } else {
        progress.text = "正在同步 ${site.displayName}\n${run.results.size + 1} / ${urls.size}"
        run.submit(capture) { result ->
          if (!isFinishing && !isDestroyed) {
            run.results.add(result)
            if (result.getString(SEARCH_STATUS) == "expired") finish() else nextPage()
          }
        }
        return@PageCheck
      }
      nextPage()
    }
    current = check
    check.start()
  }

  override fun finish() {
    if (batch != null && !isFinishing) {
      batch?.cancelUpload()
      stopService(Intent(this, PhoneSearchService::class.java))
    }
    super.finish()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    current?.dispose()
    batch?.let { run ->
      run.stop = null
      run.cancelUpload()
      if (!isFinishing && !isChangingConfigurations) stopService(Intent(this, PhoneSearchService::class.java))
    }
    super.onDestroy()
  }
}

internal class PageCheck(
  private val container: FrameLayout, private val script: String,
  private val site: PhoneSite, private val url: String, private val requiresYahooLogin: Boolean,
  private val extract: Boolean, skipAccount: Boolean = false, private val detail: Boolean = false,
  private val accountResult: (String) -> Unit = {},
  private val complete: (String, PhoneCapture?) -> Unit,
) {
  private val handler = Handler(Looper.getMainLooper())
  private val browser = WebView(container.context)
  private var generation = 0
  private var loaded = false
  private var pageFinished = false
  private var httpStatus = 0
  private var verificationPending = false
  private var checkingYahooAccount = site == PhoneSite.YAHOO && requiresYahooLogin && !skipAccount
  private var readyAddress: String? = null
  private var latestStatus = ""
  private var completed = false
  private val probe = Runnable { inspectPage() }
  private val timeout = Runnable {
    if (verificationPending) return@Runnable finishPage("verification")
    finishPage(httpFailure() ?: when {
      !loaded -> "timeout"
      checkingYahooAccount -> "auth-unconfirmed"
      detail -> "unreadable-results"
      !matchesPhoneTask(site, url, browser.url.orEmpty()) || latestStatus in mismatchedResult -> "wrong-page"
      latestStatus in unreadableResult -> latestStatus
      else -> "not-ready"
    })
  }

  fun start() {
    browser.configurePhoneSearchSettings()
    browser.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    browser.isFocusable = false
    browser.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        request.isForMainFrame && stopAtGate(request.url)

      override fun onPageStarted(view: WebView, address: String, icon: Bitmap?) {
        generation++
        loaded = false
        pageFinished = false
        httpStatus = 0
        verificationPending = false
        readyAddress = null
        latestStatus = ""
        handler.removeCallbacks(probe)
        if (stopAtGate(Uri.parse(address))) view.stopLoading()
      }

      override fun onPageCommitVisible(view: WebView, address: String) = documentAvailable(view, address)
      override fun onPageFinished(view: WebView, address: String) {
        if (view.url != address) return
        pageFinished = true
        if (verificationPending) return finishPage("verification")
        documentAvailable(view, address)
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) finishPage("network-error")
      }

      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (!request.isForMainFrame) return
        httpStatus = response.statusCode
        if (isCloudflareChallenge(response.responseHeaders)) awaitVerificationPage()
      }

      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        finishPage("network-error")
        return true
      }
    }
    // The WebView stays laid out for the site's normal loading and visibility checks.
    container.addView(browser, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    // A stopped activity may not get another layout traversal before the next page loads.
    if (container.width > 0 && container.height > 0) {
      browser.measure(View.MeasureSpec.makeMeasureSpec(container.width, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(container.height, View.MeasureSpec.EXACTLY))
      browser.layout(0, 0, container.width, container.height)
    }
    load(if (checkingYahooAccount) YAHOO_ACCOUNT_URL else if (detail) url else phoneTaskPage(site, url))
  }

  private fun load(address: String) {
    handler.removeCallbacks(timeout)
    handler.postDelayed(timeout, CHECK_TIMEOUT_MS)
    browser.loadUrl(address)
  }

  private fun stopAtGate(address: Uri): Boolean {
    if (completed) return true
    when {
      site.isSignInPage(address) -> finishPage("login")
      site.isMandarakeHomepage(address) -> finishPage("redirected-home")
      !site.allowedPage(address) -> finishPage(if (checkingYahooAccount) "auth-unconfirmed" else "wrong-page")
      else -> return false
    }
    return true
  }

  // Receiving a challenge header is not the end of a navigation. Do not run any more
  // probes on this document. A new navigation clears the flag but not the task deadline.
  private fun awaitVerificationPage() {
    verificationPending = true
    handler.removeCallbacks(probe)
    if (pageFinished) finishPage("verification")
  }

  private fun documentAvailable(view: WebView, address: String) {
    if (completed || verificationPending || view.url != address) return
    if (loaded) return
    loaded = true
    handler.post(probe)
  }

  private fun inspectPage() {
    if (completed || verificationPending || !loaded) return
    val address = browser.url ?: return
    val pageGeneration = generation
    if (detail) {
      browser.evaluateJavascript("$script(\"${site.name}\")") { raw ->
        if (completed || generation != pageGeneration || verificationPending) return@evaluateJavascript
        val data = decodeExtractionReply(raw)
        if (data?.optString("status") == "verification") return@evaluateJavascript finishPage("verification")
        val fields = data?.optJSONObject("detail")
        if (pageFinished && browser.url == address && data?.optString("pageUrl") == address && fields != null) {
          httpFailure()?.let { return@evaluateJavascript finishPage(it) }
          finishPage("ready", PhoneCapture(address, org.json.JSONArray(), "", fields))
        } else handler.postDelayed(probe, CHECK_POLL_MS)
      }
      return
    }
    val includeResults = extract && !checkingYahooAccount && readyAddress == address
    val sample = JSONObject().put("url", address)
    if (checkingYahooAccount) {
      sample.put("kind", "yahoo-account-readiness")
    } else {
      sample.put("kind", "search-readiness").put("matchesTask", matchesPhoneTask(site, url, address))
        .put("includeResults", includeResults)
      if (site == PhoneSite.YAHOO) sample.put("expected", yahooExpectedConditions(url))
        .put(REQUIRE_YAHOO_LOGIN, requiresYahooLogin)
    }
    try {
      browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$sample,\"${site.name}\")") { raw ->
        if (completed || verificationPending || generation != pageGeneration) return@evaluateJavascript
        if (browser.url == address) {
          val reply = if (includeResults) decodeExtractionReply(raw) else decodeDiagnosticReply(raw)
          latestStatus = reply?.optString(SEARCH_STATUS).orEmpty()
          when (latestStatus) {
            "verification" -> return@evaluateJavascript awaitVerificationPage()
            "login" -> return@evaluateJavascript finishPage("login")
            "ready" -> {
              // Surugaya and ordinary Yahoo listings can be verified while other resources are still loading.
              val canCheckRenderedCards = site == PhoneSite.SURUGAYA || (site == PhoneSite.YAHOO && !requiresYahooLogin)
              if (pageFinished || canCheckRenderedCards) {
                httpFailure()?.let { return@evaluateJavascript finishPage(it) }
                if (readyAddress == address) {
                  if (includeResults) finishCapture(reply, address) else readinessConfirmed()
                  return@evaluateJavascript
                }
                readyAddress = address
              }
            }
            else -> readyAddress = null
          }
          if (pageFinished) httpFailure()?.let { return@evaluateJavascript finishPage(it) }
        } else readyAddress = null
        handler.postDelayed(probe, CHECK_POLL_MS)
      }
    } catch (_: RuntimeException) {
      finishPage("network-error")
    }
  }

  private fun finishCapture(reply: JSONObject?, address: String) {
    val report = reply?.optJSONObject("report")
    val data = (reply?.opt("payload") as? String)?.takeIf { it.length <= MAX_RESULT_CHARS }
    val payload = data?.let { runCatching { JSONObject(it) }.getOrNull() }
    val items = payload?.optJSONArray(ITEMS)
    if (items == null || report == null || (site == PhoneSite.YAHOO && report.opt("yahooApplied") != true)) {
      finishPage("unreadable-results")
      return
    }
    val documentURL = payload.optString(PAGE_URL)
    if (documentURL != address || !matchesPhoneTask(site, url, documentURL)) {
      finishPage("wrong-page")
      return
    }
    val pageUrl = if (site == PhoneSite.SURUGAYA) url else documentURL
    val skipped = if (site == PhoneSite.XIANYU) report.optInt("skippedCards", 0) else 0
    finishPage("ready", PhoneCapture(pageUrl, items, extractionSummary("读取通过 · ${items.length()} 件", report), skipped = skipped))
  }

  private fun readinessConfirmed() {
    if (!checkingYahooAccount) {
      finishPage("ready")
      return
    }
    accountResult("ready")
    checkingYahooAccount = false
    loaded = false
    load(phoneTaskPage(site, url))
  }

  private fun httpFailure(): String? = when (httpStatus) {
    401 -> "login"
    403 -> "access-denied"
    429 -> "rate-limited"
    in 400..599 -> "network-error"
    else -> null
  }

  private fun finishPage(status: String, capture: PhoneCapture? = null) {
    if (completed) return
    completed = true
    if (checkingYahooAccount) accountResult(status)
    handler.post {
      dispose()
      complete(status, capture)
    }
  }

  fun dispose() {
    completed = true
    handler.removeCallbacksAndMessages(null)
    container.removeView(browser)
    browser.destroy()
  }
}
