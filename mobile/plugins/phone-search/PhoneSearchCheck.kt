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
  private val checks = ArrayList<String>()
  private var current: PageCheck? = null
  private var yahooAccountStatus: String? = null

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    urls = intent.getStringArrayListExtra(SEARCH_URLS).orEmpty().take(MAX_PHONE_CHECK_PAGES)
    checks.addAll(state?.getStringArrayList(SEARCH_CHECKS).orEmpty())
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
      text = "取消检查"
      setOnClickListener { finish() }
    })
    container.addView(panel, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    setContentView(container)
    nextPage()
  }

  override fun onSaveInstanceState(state: Bundle) {
    state.putStringArrayList(SEARCH_CHECKS, ArrayList(checks))
    super.onSaveInstanceState(state)
  }

  private fun nextPage() {
    if (isFinishing || isDestroyed) return
    val url = urls.getOrNull(checks.size)
    if (url == null) {
      setResult(RESULT_OK, Intent().putStringArrayListExtra(SEARCH_CHECKS, checks))
      finish()
      return
    }
    val site = phoneSite(url)
    val requiresYahooLogin = intent.getBooleanArrayExtra(REQUIRE_YAHOO_LOGIN)?.getOrNull(checks.size) ?: false
    val accountBlocker = yahooAccountStatus?.takeIf { site == PhoneSite.YAHOO && requiresYahooLogin && it != "ready" }
    if (site == null || accountBlocker != null) {
      checks.add(accountBlocker ?: "invalid-url")
      handler.post(::nextPage)
      return
    }
    progress.text = "正在检查 ${site.displayName}\n${checks.size + 1} / ${urls.size}"
    val check = PageCheck(site, url, requiresYahooLogin)
    current = check
    check.start()
  }

  private inner class PageCheck(
    private val site: PhoneSite, private val url: String, private val requiresYahooLogin: Boolean,
  ) {
    private val browser = WebView(this@PhoneSearchCheckActivity)
    private var generation = 0
    private var loaded = false
    private var pageFinished = false
    private var httpStatus = 0
    private var checkingYahooAccount = site == PhoneSite.YAHOO && requiresYahooLogin && yahooAccountStatus == null
    private var readyAddress: String? = null
    private var latestStatus = ""
    private var completed = false
    private val probe = Runnable { inspectPage() }
    private val timeout = Runnable {
      finishPage(httpFailure() ?: when {
        !loaded -> "timeout"
        checkingYahooAccount -> "auth-unconfirmed"
        !matchesPhoneTask(site, url, browser.url.orEmpty()) || latestStatus in mismatchedResult -> "wrong-page"
        latestStatus in unreadableResult -> "unreadable-results"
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
          readyAddress = null
          latestStatus = ""
          handler.removeCallbacks(probe)
          if (stopAtGate(Uri.parse(address))) view.stopLoading()
        }

        override fun onPageCommitVisible(view: WebView, address: String) = documentAvailable(view, address)
        override fun onPageFinished(view: WebView, address: String) {
          if (view.url == address) pageFinished = true
          documentAvailable(view, address)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
          if (request.isForMainFrame) finishPage("network-error")
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
          if (request.isForMainFrame) httpStatus = response.statusCode
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
          finishPage("network-error")
          return true
        }
      }
      // The WebView stays laid out for the site's normal loading and visibility checks.
      container.addView(browser, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
      load(if (checkingYahooAccount) YAHOO_ACCOUNT_URL else phoneTaskPage(site, url))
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
        !site.allowedPage(address) -> finishPage(if (checkingYahooAccount) "auth-unconfirmed" else "wrong-page")
        else -> return false
      }
      return true
    }

    private fun documentAvailable(view: WebView, address: String) {
      if (completed || view.url != address) return
      if (loaded) return
      loaded = true
      handler.post(probe)
    }

    private fun inspectPage() {
      if (completed || !loaded || isFinishing || isDestroyed) return
      val address = browser.url ?: return
      val pageGeneration = generation
      val sample = JSONObject().put("url", address)
      if (checkingYahooAccount) {
        sample.put("kind", "yahoo-account-readiness")
      } else {
        sample.put("kind", "search-readiness").put("matchesTask", matchesPhoneTask(site, url, address))
        if (site == PhoneSite.YAHOO) sample.put("expected", yahooExpectedConditions(url))
          .put(REQUIRE_YAHOO_LOGIN, requiresYahooLogin)
      }
      try {
        browser.evaluateJavascript("$script($MAX_RESULT_CHARS,$sample,\"${site.name}\")") { raw ->
          if (completed || isFinishing || isDestroyed || generation != pageGeneration) return@evaluateJavascript
          if (browser.url == address) {
            latestStatus = decodeDiagnosticReply(raw)?.optString("status").orEmpty()
            when (latestStatus) {
              "verification" -> return@evaluateJavascript finishPage("verification")
              "login" -> return@evaluateJavascript finishPage("login")
              "ready" -> {
                httpFailure()?.let { return@evaluateJavascript finishPage(it) }
                // A second read on the same document avoids accepting results during a site redirect.
                if (readyAddress == address) return@evaluateJavascript readinessConfirmed()
                readyAddress = address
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

    private fun readinessConfirmed() {
      if (!checkingYahooAccount) {
        finishPage("ready")
        return
      }
      yahooAccountStatus = "ready"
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

    private fun finishPage(status: String) {
      if (completed || isFinishing || isDestroyed) return
      completed = true
      if (checkingYahooAccount) yahooAccountStatus = status
      handler.post {
        if (isFinishing || isDestroyed) return@post
        dispose()
        current = null
        checks.add(status)
        nextPage()
      }
    }

    fun dispose() {
      completed = true
      handler.removeCallbacks(timeout)
      handler.removeCallbacks(probe)
      container.removeView(browser)
      browser.destroy()
    }
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    current?.dispose()
    super.onDestroy()
  }
}
