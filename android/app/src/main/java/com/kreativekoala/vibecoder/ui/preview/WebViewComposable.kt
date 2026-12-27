package com.kreativekoala.vibecoder.ui.preview

import android.annotation.SuppressLint
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import com.kreativekoala.vibecoder.R
import java.io.File

/**
 * A project's files, shown on an https origin of their own that only this view answers (nothing leaves the device for it).
 * The files may be somebody else's code, so the view has no access to local files or content providers: never load them from
 * file://. [origin] keeps one app's web storage apart from another's: pass the project id for an app the person did not write.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WebViewComposable(
    bundleDir: File,
    modifier: Modifier = Modifier,
    reloadTrigger: Int = 0,
    origin: String = PreviewOrigin.OWN,
    onRuntimeError: ((String) -> Unit)? = null,
    /** Visual edit: while true the next tap on the page picks an element for [onPick]. */
    picking: Boolean = false,
    onPick: ((PickedElement) -> Unit)? = null,
    /** Each page load's outcome (null = loaded, else a fail kind), see [PreviewLoadTracker]. Null = not tracked. */
    onLoadOutcome: ((String?) -> Unit)? = null
) {
    // key on bundleDir path so the WebView is recreated when the bundle changes (e.g. after tweak)
    key(bundleDir.absolutePath) {
        val host = PreviewOrigin.host(origin)
        val address = "https://$host/index.html"
        val chrome = rememberFilePickerChromeClient(address)
        chrome.onError = onRuntimeError
        chrome.onPick = onPick
        var pickSent by remember { mutableStateOf(false) }
        val outcome = androidx.compose.runtime.rememberUpdatedState(onLoadOutcome)
        val loads = remember { if (onLoadOutcome == null) null else PreviewLoadTracker { kind -> outcome.value?.invoke(kind) } }
        // Reload only on a new press: `update` runs on every recomposition, and reloading there (once any change had bumped the
        // trigger) threw away the Select script each time it was turned on, so taps on the page picked nothing.
        var lastReload by remember { mutableIntStateOf(reloadTrigger) }
        AndroidView(
            factory = { context ->
                // The app's own origin stays in the WebView; every other link (WhatsApp, phone, mail, other sites) goes to the system.
                val router = LinkRouter(host, null) { it.getString(R.string.preview_no_app_for_link) }
                chrome.router = router
                val view = WebView(context)
                chrome.pageUrl = { view.url }
                val files = WebViewAssetLoader.Builder()
                    .setDomain(host)
                    .addPathHandler("/", WebViewAssetLoader.InternalStoragePathHandler(context, bundleDir))
                    .build()
                view.apply {
                    fillWhatItIsGiven()
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        keepOutOfTheApp()
                        loadWithOverviewMode = true
                        useWideViewPort = true
                        setSupportZoom(true)
                        builtInZoomControls = true
                        displayZoomControls = false
                        // the files are on the device and change under the same address after a tweak
                        cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
                        setSupportMultipleWindows(true) // window.open and target=_blank reach onCreateWindow (LinkRouting.kt)
                        javaScriptCanOpenWindowsAutomatically = true
                    }

                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                            files.shouldInterceptRequest(request.url)

                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                            router.onNavigation(view, request)

                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                            super.onReceivedError(view, request, error)
                            if (request.isForMainFrame) loads?.onMainFrameError(error.errorCode)
                        }

                        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                            super.onPageStarted(view, url, favicon)
                            loads?.onPageStarted(url)
                        }

                        override fun onPageFinished(view: WebView, url: String?) {
                            super.onPageFinished(view, url)
                            loads?.onPageFinished(url)
                        }

                        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                            super.onReceivedHttpError(view, request, errorResponse)
                            if (request.isForMainFrame && errorResponse.statusCode >= 400) loads?.onMainFrameHttpError()
                        }

                        override fun onReceivedSslError(view: WebView, handler: android.webkit.SslErrorHandler, error: android.net.http.SslError) {
                            loads?.onSslError()
                            super.onReceivedSslError(view, handler, error) // cancels, as before
                        }
                    }
                    webChromeClient = chrome

                    setBackgroundColor(android.graphics.Color.BLACK)

                    if (File(bundleDir, "index.html").exists()) {
                        loadUrl(address)
                    }
                }
            },
            update = { webView ->
                if (PreviewReload.isNewPress(reloadTrigger, lastReload)) {
                    lastReload = reloadTrigger
                    if (File(bundleDir, "index.html").exists()) webView.loadUrl(address)
                }
                if (picking != pickSent) { pickSent = picking; webView.evaluateJavascript(if (picking) VisualEdit.start() else VisualEdit.stop(), null) }
            },
            modifier = modifier
        )
    }
}

/**
 * Without this, a view Compose hosts is given a wrap-content height, and a WebView with one lays every page out in a viewport
 * of no height: vh and percentage heights come to zero, however large the view is on screen.
 */
private fun WebView.fillWhatItIsGiven() {
    layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
}

/** What every view that runs a previewed app is denied: the device's files and this app's content providers. */
@Suppress("DEPRECATION")
private fun WebSettings.keepOutOfTheApp() {
    allowFileAccess = false
    allowContentAccess = false
    allowFileAccessFromFileURLs = false
    allowUniversalAccessFromFileURLs = false
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun UrlWebViewComposable(
    url: String,
    modifier: Modifier = Modifier,
    reloadTrigger: Int = 0,
    onRuntimeError: ((String) -> Unit)? = null,
    picking: Boolean = false,
    onPick: ((PickedElement) -> Unit)? = null,
    /** Each page load's outcome (null = loaded, else a fail kind), see [PreviewLoadTracker]. Null = not tracked. */
    onLoadOutcome: ((String?) -> Unit)? = null
) {
    var lastReload by remember(url) { mutableIntStateOf(0) }
    var pickSent by remember(url) { mutableStateOf(false) }
    key(url) {
        val chrome = rememberFilePickerChromeClient(url)
        val outcome = androidx.compose.runtime.rememberUpdatedState(onLoadOutcome)
        val loads = remember { if (onLoadOutcome == null) null else PreviewLoadTracker { kind -> outcome.value?.invoke(kind) } }
        chrome.onError = onRuntimeError
        chrome.onPick = onPick
        AndroidView(
            factory = { context ->
                // The preview's own host stays in the WebView; every other link (WhatsApp, phone, mail, other sites) goes to the system.
                val router = LinkRouter(android.net.Uri.parse(url).host, null) { it.getString(R.string.preview_no_app_for_link) }
                chrome.router = router
                val view = WebView(context)
                chrome.pageUrl = { view.url }
                view.apply {
                    fillWhatItIsGiven()
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        keepOutOfTheApp() // the default differs by Android version
                        loadWithOverviewMode = true
                        useWideViewPort = true
                        setSupportZoom(true)
                        builtInZoomControls = true
                        displayZoomControls = false
                        // Always revalidate against the server so post-tweak
                        // bundles are picked up. The preview server sends
                        // Cache-Control: no-cache, but WebView's default
                        // (LOAD_DEFAULT) still serves stale entries from
                        // its disk cache after redirects/reloads. NO_CACHE
                        // forces a network fetch every load.
                        cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
                        // Views inside this app are not visits to a published app (the server leaves this marker out).
                        userAgentString = "$userAgentString VibeBuildApp"
                        setSupportMultipleWindows(true) // window.open and target=_blank reach onCreateWindow (LinkRouting.kt)
                        javaScriptCanOpenWindowsAutomatically = true
                    }

                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                            router.onNavigation(view, request)

                        // The page itself (not a picture or script on it) could not be loaded: one of the moments the optional question may be asked.
                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                            super.onReceivedError(view, request, error)
                            if (request.isForMainFrame) {
                                loads?.onMainFrameError(error.errorCode)
                                com.kreativekoala.vibecoder.lifecycle.RiskPrompts.onMoment(view.context.applicationContext, com.kreativekoala.vibecoder.lifecycle.Moment.PREVIEW_FAILED)
                            }
                        }

                        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                            super.onPageStarted(view, url, favicon)
                            loads?.onPageStarted(url)
                        }

                        override fun onPageFinished(view: WebView, url: String?) {
                            super.onPageFinished(view, url)
                            loads?.onPageFinished(url)
                        }

                        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                            super.onReceivedHttpError(view, request, errorResponse)
                            if (request.isForMainFrame && errorResponse.statusCode >= 400) loads?.onMainFrameHttpError()
                        }

                        override fun onReceivedSslError(view: WebView, handler: android.webkit.SslErrorHandler, error: android.net.http.SslError) {
                            loads?.onSslError()
                            super.onReceivedSslError(view, handler, error) // cancels, as before
                        }
                    }
                    webChromeClient = chrome

                    setBackgroundColor(android.graphics.Color.BLACK)

                    loadUrl(url)
                }
            },
            update = { webView ->
                // Only fire on actual reloadTrigger increments — `update`
                // runs on every recomposition, and an unconditional reload
                // here used to loop the WebView on unrelated state changes.
                if (reloadTrigger != lastReload) {
                    lastReload = reloadTrigger
                    if (reloadTrigger > 0) {
                        // Clear cached page bytes before re-fetching so the
                        // post-tweak bundle is guaranteed fresh.
                        webView.clearCache(true)
                        webView.loadUrl(url)
                    }
                }
                if (picking != pickSent) { pickSent = picking; webView.evaluateJavascript(if (picking) VisualEdit.start() else VisualEdit.stop(), null) }
            },
            modifier = modifier
        )
    }
}

/** When the preview reloads: only when the reload count moved since the view last loaded (kept apart so it is tested). */
object PreviewReload {
    fun isNewPress(trigger: Int, lastLoaded: Int): Boolean = trigger != lastLoaded && trigger > 0
}
