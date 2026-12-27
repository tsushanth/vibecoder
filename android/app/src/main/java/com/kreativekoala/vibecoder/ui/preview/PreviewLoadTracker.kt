package com.kreativekoala.vibecoder.ui.preview

import android.webkit.WebViewClient

/**
 * Whether the live preview page loaded (2026-12-27): a broken preview must look different from one nobody opened. One tracker per
 * WebView. For each page load it reports at most one outcome: [onOutcome] with null for a page that finished without a main-frame
 * error, or with a fail kind from [FAIL_KINDS] for one whose page itself (not a picture or script on it) failed. A failed load is
 * not also reported as loaded when the WebView then finishes its error page. Pages that are not the app (about:blank, data:) are
 * ignored. Only the outcome is reported, never the address or the error text.
 */
class PreviewLoadTracker(private val onOutcome: (failKind: String?) -> Unit) {
    private var settled = true

    fun onPageStarted(url: String?) {
        settled = !isAppPage(url)
    }

    fun onPageFinished(url: String?) {
        if (settled || !isAppPage(url)) return
        settled = true
        onOutcome(null)
    }

    /** A main-frame load error, with WebViewClient's error code. Sub-resource errors are the caller's to leave out. */
    fun onMainFrameError(errorCode: Int) = fail(kindOf(errorCode))

    /** The page itself answered with an HTTP error status (4xx/5xx). */
    fun onMainFrameHttpError() = fail(KIND_HTTP)

    fun onSslError() = fail(KIND_SSL)

    private fun fail(kind: String) {
        if (settled) return
        settled = true
        onOutcome(kind)
    }

    companion object {
        const val KIND_NETWORK = "network"
        const val KIND_TIMEOUT = "timeout"
        const val KIND_HTTP = "http"
        const val KIND_SSL = "ssl"
        const val KIND_OTHER = "other"
        /** The server's PREVIEW_FAIL_KINDS (backend/lib/appEvents.js). */
        val FAIL_KINDS = setOf(KIND_NETWORK, KIND_TIMEOUT, KIND_HTTP, KIND_SSL, KIND_OTHER)

        fun isAppPage(url: String?): Boolean = url != null && (url.startsWith("https://") || url.startsWith("http://"))

        fun kindOf(errorCode: Int): String = when (errorCode) {
            WebViewClient.ERROR_HOST_LOOKUP, WebViewClient.ERROR_CONNECT, WebViewClient.ERROR_IO -> KIND_NETWORK
            WebViewClient.ERROR_TIMEOUT -> KIND_TIMEOUT
            WebViewClient.ERROR_FAILED_SSL_HANDSHAKE -> KIND_SSL
            else -> KIND_OTHER
        }
    }
}

/** The live preview's load outcomes go to app_events (preview_loaded / preview_load_failed) through ScreenEvents. */
object PreviewLoadReport {
    fun report(failKind: String?) {
        val events = com.kreativekoala.vibecoder.analytics.ScreenEvents
        if (failKind == null) events.send(events.PREVIEW_LOADED) else events.send(events.PREVIEW_LOAD_FAILED, failKind)
    }
}
