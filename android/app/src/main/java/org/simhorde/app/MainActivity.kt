package org.simhorde.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsetsController
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * The app is the site: sim-horde.org full screen, so it looks and behaves exactly like the website, with app touches
 * around it (a branded loading screen, an offline screen with Try again, the back button going back through pages, and
 * links to other sites opening in the phone's browser).
 *
 * The page's own "Help from this device" controls drive the app's helper ([HordeService]) through a message channel
 * that only pages on sim-horde.org can use: the app keeps helping with the screen off, which a page can't.
 */
class MainActivity : Activity() {
    companion object {
        const val GROUND = 0xFFEEF2F4.toInt()      // the site's background
        const val INK = 0xFF0F1B2A.toInt()
        const val COBALT = 0xFF1F4BFF.toInt()
        const val EXTRA_SECTION = "section"
    }

    private val ui = Handler(Looper.getMainLooper())
    private lateinit var web: WebView
    private lateinit var cover: View          // the loading screen, until the first page has drawn
    private lateinit var offline: View
    private var page: JavaScriptReplyProxy? = null
    private var failed = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(this).apply { setBackgroundColor(GROUND); fitsSystemWindows = true }   // Android 15+ draws edge to edge

        web = WebView(this).apply {
            setBackgroundColor(GROUND)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = true
            settings.setSupportMultipleWindows(false)
            // the site's text is sized for a computer screen held at arm's length; on a phone it reads small, so the
            // app shows it 40% bigger (on top of the phone's own font size setting)
            settings.textZoom = (resources.configuration.fontScale * 140).toInt()
            settings.userAgentString = settings.userAgentString + " SimHordeApp/" + appVersion()
            overScrollMode = View.OVER_SCROLL_NEVER
            webViewClient = Client()
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "SimHordeApp", setOf(Horde.SITE)) { _, message, _, isMainFrame, reply ->
                if (isMainFrame) { page = reply; handle(message.data ?: "") }
            }
        }
        root.addView(web, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        offline = offlineView().also { it.visibility = View.GONE; root.addView(it, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)) }
        cover = coverView().also { root.addView(it, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)) }
        setContentView(root)
        // dark icons on the light site. Only after setContentView: before it the window has no decor view yet, and
        // asking for its insets controller crashes the app on launch
        if (Build.VERSION.SDK_INT >= 30) window.insetsController?.setSystemBarsAppearance(
            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)

        if (Build.VERSION.SDK_INT >= 33) {
            // Android 13+ (and every phone once the app targets Android 16) sends Back here instead of onBackPressed
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { back() }
        }
        if (savedInstanceState != null && web.restoreState(savedInstanceState) != null) cover.visibility = View.GONE
        else web.loadUrl(startUrl(intent))
    }

    private fun startUrl(i: Intent?): String =
        Horde.SITE + "/" + (if (i?.getStringExtra(EXTRA_SECTION) == "help") "#room" else "")

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // from the helping notification: show the help controls
        if (intent.getStringExtra(EXTRA_SECTION) == "help")
            web.evaluateJavascript("(document.getElementById('room')||document.getElementById('help')||document.body).scrollIntoView({block:'center'})", null)
    }

    private inner class Client : WebViewClient() {
        // pages on sim-horde.org stay in the app; anything else (GitHub, donations, map credits) opens in the browser
        override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
            val u = req.url
            val host = u.host ?: return false
            if ((u.scheme == "https" || u.scheme == "http") && (host == "sim-horde.org" || host.endsWith(".sim-horde.org"))) {
                // donations aren't offered inside the app (Google Play's payments rules): that page opens in the browser
                if (u.path?.startsWith("/donate") != true) return false
            }
            try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
            return true
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            if (!failed) { offline.visibility = View.GONE; hideCover() }
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (!failed) hideCover()
        }

        override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
            if (!req.isForMainFrame) return
            failed = true
            view.stopLoading()
            offline.visibility = View.VISIBLE
            hideCover()
        }
    }

    private fun hideCover() {
        if (cover.visibility != View.VISIBLE) return
        cover.animate().alpha(0f).setDuration(250).withEndAction { cover.visibility = View.GONE }.start()
    }

    private fun retry() {
        failed = false
        offline.visibility = View.GONE
        if (web.url.isNullOrEmpty() || web.url == "about:blank") web.loadUrl(Horde.SITE) else web.reload()
    }

    private fun back() {
        when {
            offline.visibility == View.VISIBLE && web.canGoBack() -> { offline.visibility = View.GONE; failed = false; web.goBack() }
            web.canGoBack() -> web.goBack()
            else -> finish()
        }
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onBackPressed() { back() }   // Android 12 and older

    // ---- the page's help controls <-> the app's helper ----

    private fun handle(raw: String) {
        val m = try { JSONObject(raw) } catch (_: Exception) { return }
        val prefs = getSharedPreferences("horde", MODE_PRIVATE)
        if (m.has("name")) prefs.edit().putString("name", m.optString("name").take(32)).apply()
        if (m.has("wifiOnly")) prefs.edit().putBoolean("wifiOnly", m.optBoolean("wifiOnly")).apply()
        if (m.has("chargingOnly")) prefs.edit().putBoolean("chargingOnly", m.optBoolean("chargingOnly")).apply()
        when (m.optString("cmd")) {
            "start" -> {
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
                HordeService.start(this)
                ui.postDelayed({ tell() }, 400)
            }
            "stop" -> {
                prefs.edit().putBoolean("helping", false).apply()
                HordeService.stop(this)
                ui.postDelayed({ tell() }, 400)
            }
            // the phone's battery settings list, where "Don't optimize" lets it keep going with the screen off
            "battery" -> try { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } catch (_: Exception) {}
        }
        tell()
    }

    /** Sends the helper's state to the page. */
    private fun tell() {
        val p = page ?: return
        val prefs = getSharedPreferences("horde", MODE_PRIVATE)
        val pm = getSystemService(PowerManager::class.java)
        val s = JSONObject()
            .put("running", HordeService.running)
            .put("status", HordeService.status)
            .put("done", HordeService.done)
            .put("kudos", HordeService.kudos)
            .put("name", prefs.getString("name", ""))
            .put("wifiOnly", prefs.getBoolean("wifiOnly", true))
            .put("chargingOnly", prefs.getBoolean("chargingOnly", false))
            .put("unrestricted", pm.isIgnoringBatteryOptimizations(packageName))
        try { p.postMessage(s.toString()) } catch (_: Exception) {}
    }

    // ---- screens drawn by the app ----

    private fun mark(size: Int) = ImageView(this).apply {
        setImageResource(R.mipmap.ic_launcher)
        layoutParams = LinearLayout.LayoutParams(size, size).apply { gravity = Gravity.CENTER_HORIZONTAL }
    }

    private fun coverView(): View {
        val dp = resources.displayMetrics.density
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setBackgroundColor(INK)
            isClickable = true
            addView(mark((96 * dp).toInt()))
            addView(TextView(context).apply {
                text = "Sim Horde"; textSize = 30f; typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
                setTextColor(Color.WHITE); gravity = Gravity.CENTER; setPadding(0, (16 * dp).toInt(), 0, (6 * dp).toInt())
            })
            addView(TextView(context).apply {
                text = "One shared world, powered by everyone's devices"; textSize = 15f
                setTextColor(0xFFB8C4D6.toInt()); gravity = Gravity.CENTER; setPadding((32 * dp).toInt(), 0, (32 * dp).toInt(), 0)
            })
        }
    }

    private fun offlineView(): View {
        val dp = resources.displayMetrics.density
        val pad = (32 * dp).toInt()
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setBackgroundColor(GROUND); setPadding(pad, pad, pad, pad)
            isClickable = true
            addView(mark((72 * dp).toInt()))
            addView(TextView(context).apply {
                text = "Can't reach the world right now"; textSize = 22f; typeface = Typeface.DEFAULT_BOLD
                setTextColor(INK); gravity = Gravity.CENTER; setPadding(0, (20 * dp).toInt(), 0, (8 * dp).toInt())
            })
            addView(TextView(context).apply {
                text = "Check that the phone is online, then try again. If the app was helping, it carries on by itself once the connection is back."
                textSize = 15f; setTextColor(0xFF3A4A5C.toInt()); gravity = Gravity.CENTER
            })
            addView(Button(context).apply {
                text = "Try again"; isAllCaps = false; textSize = 16f; setTextColor(Color.WHITE)
                background = android.graphics.drawable.GradientDrawable().apply { setColor(COBALT); cornerRadius = 10 * dp }
                setPadding((28 * dp).toInt(), (12 * dp).toInt(), (28 * dp).toInt(), (12 * dp).toInt())
                setOnClickListener { retry() }
            }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = (24 * dp).toInt(); gravity = Gravity.CENTER_HORIZONTAL })
        }
    }

    private fun appVersion(): String = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "1" } catch (_: Exception) { "1" }

    // ---- lifecycle ----

    private val tick = object : Runnable { override fun run() { tell(); ui.postDelayed(this, 1000) } }
    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }
    override fun onResume() { super.onResume(); web.onResume(); ui.post(tick) }
    override fun onPause() { ui.removeCallbacks(tick); web.onPause(); super.onPause() }
    override fun onDestroy() { web.destroy(); super.onDestroy() }
}
