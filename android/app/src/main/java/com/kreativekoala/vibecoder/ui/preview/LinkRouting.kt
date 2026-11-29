package com.kreativekoala.vibecoder.ui.preview

// WebView glue for LinkCore: links, redirects, window.open and target=_blank. All decisions are in LinkCore / UrlPolicy (JVM tested).
// The same file is kept, byte for byte apart from the package line, in worker/apk-template (the exported APK shell);
// worker/test/apk/linkPolicy.test.mjs fails if the copies differ.

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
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
    private val limiter = LaunchLimiter({ SystemClock.elapsedRealtime() })

    fun coreFor(view: WebView): LinkCore = LinkCore(appHost, fileRoot, limiter, AndroidLinkHost(view, noAppMessage))
}

private class AndroidLinkHost(private val view: WebView, private val noAppMessage: (Context) -> String) : LinkHost {
    /** ACTION_VIEW with the browsable category and nothing else from the page: no component, package, selector or grants. */
    override fun startView(uri: String): Boolean {
        val context = view.context
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addCategory(Intent.CATEGORY_BROWSABLE)
            if (activityOf(context) == null) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            false
        }
    }

    override fun loadInApp(url: String) = view.loadUrl(url)

    override fun showNoApp() {
        try {
            Toast.makeText(view.context, noAppMessage(view.context), Toast.LENGTH_SHORT).show()
        } catch (e: RuntimeException) {
            // no message is better than a crash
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
        router.coreFor(view).onNavigation(request.url.toString(), request.isForMainFrame, request.hasGesture())
}

/**
 * window.open and target=_blank. A popup WebView only learns where it is going, then is thrown away: the URL is routed like any
 * other link. The page still gets a window object back (a WebView cannot say "blocked" once it has agreed to open one), so a
 * page cannot see a failed hand-off; the user sees the toast instead. Popups with no user gesture are refused (null to the page).
 */
open class RoutingChromeClient(private val router: LinkRouter) : WebChromeClient() {
    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
        val transport = resultMsg.obj as? WebView.WebViewTransport
        val core = router.coreFor(view)
        if (!core.acceptNewWindow(isUserGesture, transport != null)) return false
        val session = NewWindowSession(core)
        val popup = WebView(view.context)
        // Handler, not View.post: a popup that is never attached to a window would never run a View.post action.
        val handler = Handler(Looper.getMainLooper())
        var destroyed = false
        fun finish() {
            if (destroyed) return
            destroyed = true
            handler.post {
                popup.stopLoading()
                popup.destroy()
            }
        }
        popup.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                if (session.take(request.url.toString())) finish()
                return true
            }

            override fun onPageStarted(v: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                if (session.take(url)) finish()
            }
        }
        // window.open('') followed by a later location change: give up on a popup that never says where it goes.
        handler.postDelayed({ finish() }, 15_000)
        transport!!.webView = popup
        resultMsg.sendToTarget()
        return true
    }
}
