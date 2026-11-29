package com.kreativekoala.vibecoder.ui.preview

// WebView glue for UrlPolicy: links, redirects, window.open and target=_blank. The same file is kept, byte for byte apart from
// the package line, in worker/apk-template (the exported APK shell); worker/test/apk/linkPolicy.test.mjs fails if they drift.

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast

class LinkRouter(
    private val appHost: String?,
    private val fileRoot: String?,
    private val noAppMessage: (Context) -> String
) {
    /** For shouldOverrideUrlLoading: true means handled here, so the WebView must not load the URL itself. */
    fun shouldOverride(view: WebView, url: String?, isMainFrame: Boolean): Boolean {
        when (val action = UrlPolicy.decide(url, appHost, fileRoot, isMainFrame)) {
            is UrlAction.LoadInApp -> return false
            is UrlAction.OpenExternal -> openExternal(view.context, action)
            is UrlAction.Ignore -> Unit
        }
        return true
    }

    /** For a URL a page asked to open in a new window: same rules, and what stays in the app loads in place (history keeps Back working). */
    fun routeNewWindow(main: WebView, url: String?) {
        when (val action = UrlPolicy.decide(url, appHost, fileRoot, true)) {
            is UrlAction.LoadInApp -> main.loadUrl(url!!.trim())
            is UrlAction.OpenExternal -> openExternal(main.context, action)
            is UrlAction.Ignore -> Unit
        }
    }

    /** ACTION_VIEW with the browsable category and nothing else from the page; never throws when no app can handle it. */
    fun openExternal(context: Context, action: UrlAction.OpenExternal) {
        if (launch(context, action.uri)) return
        val fallback = action.fallbackUri
        if (fallback != null && launch(context, fallback)) return
        try {
            Toast.makeText(context, noAppMessage(context), Toast.LENGTH_SHORT).show()
        } catch (e: RuntimeException) {
            // no message is better than a crash
        }
    }

    private fun launch(context: Context, uri: String): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addCategory(Intent.CATEGORY_BROWSABLE)
            if (activityOf(context) == null) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            false
        } catch (e: SecurityException) {
            false
        }
    }

    private fun activityOf(context: Context): Activity? {
        var c: Context? = context
        while (c is ContextWrapper) {
            if (c is Activity) return c
            c = c.baseContext
        }
        return null
    }
}

open class RoutingWebViewClient(private val router: LinkRouter) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        router.shouldOverride(view, request.url.toString(), request.isForMainFrame)
}

/**
 * window.open and target=_blank. A popup WebView only learns where it is going, then is thrown away: the URL is routed like any
 * other link. The page still gets a window object back (a WebView cannot say "blocked" once it has agreed to open one), so a
 * page cannot see a failed hand-off; the user sees the toast instead. Popups with no user gesture are refused (null to the page).
 */
open class RoutingChromeClient(private val router: LinkRouter) : WebChromeClient() {
    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
        if (!isUserGesture) return false
        val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
        val popup = WebView(view.context)
        // Handler, not View.post: a popup that is never attached to a window would never run a View.post action.
        val handler = Handler(Looper.getMainLooper())
        var done = false
        fun finish() {
            if (done) return
            done = true
            handler.post {
                popup.stopLoading()
                popup.destroy()
            }
        }
        fun take(url: String?) {
            if (done || url.isNullOrBlank() || url == "about:blank") return
            router.routeNewWindow(view, url)
            finish()
        }
        popup.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                take(request.url.toString())
                return true
            }

            override fun onPageStarted(v: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                take(url)
            }
        }
        // window.open('') followed by a later location change: give up on a popup that never says where it goes.
        handler.postDelayed({ finish() }, 15_000)
        transport.webView = popup
        resultMsg.sendToTarget()
        return true
    }
}
