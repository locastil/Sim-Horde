package org.simhorde.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * The simulation itself: sim-horde.org, full screen, so the app always shows the live world as the site does.
 * The site's "Help from this device" controls open the app's own helper screen ([HelpActivity]) instead, because the
 * app can keep helping with the screen off, which a page can't.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            fitsSystemWindows = true                       // Android 15+ draws edge to edge
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = true
            addJavascriptInterface(Bridge(), "SimHordeApp")
            webViewClient = object : WebViewClient() {
                // pages on sim-horde.org stay in the app; anything else opens in the phone's browser
                override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                    val host = req.url.host ?: return false
                    if (host == "sim-horde.org" || host.endsWith(".sim-horde.org")) return false
                    startActivity(Intent(Intent.ACTION_VIEW, req.url))
                    return true
                }

                override fun onPageFinished(view: WebView, url: String) {
                    // route the site's "Help from this device" link and Start button to the app's helper screen
                    view.evaluateJavascript("""
                        (function () {
                          if (window.__simHordeApp) return; window.__simHordeApp = true;
                          document.addEventListener('click', function (e) {
                            var t = e.target && e.target.closest && e.target.closest('a[href="#help"], #helpStart');
                            if (!t) return;
                            e.preventDefault(); e.stopImmediatePropagation();
                            SimHordeApp.openHelper();
                          }, true);
                        })();
                    """.trimIndent(), null)
                }
            }
        }
        setContentView(web)
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl(Horde.SITE)
    }

    inner class Bridge {
        @JavascriptInterface
        fun openHelper() { runOnUiThread { startActivity(Intent(this@MainActivity, HelpActivity::class.java)) } }
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else super.onBackPressed() }

    override fun onResume() { super.onResume(); web.onResume() }
    override fun onPause() { web.onPause(); super.onPause() }
    override fun onDestroy() { web.destroy(); super.onDestroy() }
}
