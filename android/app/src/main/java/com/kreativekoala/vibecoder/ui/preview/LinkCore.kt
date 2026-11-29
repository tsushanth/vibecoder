package com.kreativekoala.vibecoder.ui.preview

// The decisions behind the WebView link handling, with no Android classes so they run in plain JVM unit tests (LinkCoreTest).
// LinkRouting.kt is the thin Android glue. The same file is kept, byte for byte apart from this package line, in
// worker/apk-template; worker/test/apk/linkPolicy.test.mjs fails if the copies differ.

/** What the core needs from the platform. */
interface LinkHost {
    /** Start ACTION_VIEW for [uri]. Returns false when no app can handle it; may throw (the core treats that as "no handler"). */
    fun startView(uri: String): Boolean

    /** Load [url] in the app's own WebView. */
    fun loadInApp(url: String)

    /** Tell the user that nothing could open the link. Must not throw. */
    fun showNoApp()
}

/**
 * Token bucket for navigations that start another app without a user gesture: [burst] at once, then one per [refillMs].
 * Lets "tap Pay, await the server, then redirect" work, stops a script from looping tel:/upi:/sms: launches.
 */
class LaunchLimiter(private val clock: () -> Long, private val refillMs: Long = 3000, private val burst: Int = 2) {
    private var tokens = burst
    private var last = clock()

    fun tryAcquire(): Boolean {
        val now = clock()
        if (tokens >= burst) {
            last = now
        } else {
            val n = (now - last) / refillMs
            if (n > 0) {
                tokens = minOf(burst.toLong(), tokens + n).toInt()
                last += n * refillMs
                if (tokens >= burst) last = now
            }
        }
        if (tokens <= 0) return false
        tokens--
        return true
    }
}

class LinkCore(
    private val appHost: String?,
    private val fileRoot: String?,
    private val limiter: LaunchLimiter,
    private val host: LinkHost
) {
    /** For shouldOverrideUrlLoading: true means handled here, so the WebView must not load the URL itself. */
    fun onNavigation(url: String?, isMainFrame: Boolean, hasGesture: Boolean): Boolean {
        when (val action = UrlPolicy.decide(url, appHost, fileRoot, isMainFrame)) {
            is UrlAction.LoadInApp -> return false
            is UrlAction.Navigate -> host.loadInApp(action.url)
            is UrlAction.OpenExternal -> if (hasGesture || limiter.tryAcquire()) open(action)
            is UrlAction.Ignore -> Unit
        }
        return true
    }

    /** onCreateWindow: a popup needs a user gesture and a transport to hand the new window to. */
    fun acceptNewWindow(isUserGesture: Boolean, hasTransport: Boolean): Boolean = isUserGesture && hasTransport

    /** Where a new window says it is going. */
    fun onNewWindowTarget(url: String?) {
        when (val action = UrlPolicy.decideNewWindow(url, appHost, fileRoot)) {
            is UrlAction.Navigate -> host.loadInApp(action.url)
            is UrlAction.OpenExternal -> open(action)
            else -> Unit
        }
    }

    /** ACTION_VIEW with a fallback; never throws, and says so when nothing can open the link. */
    fun open(action: UrlAction.OpenExternal) {
        if (start(action.uri)) return
        val fallback = action.fallbackUri
        if (fallback != null && start(fallback)) return
        host.showNoApp()
    }

    private fun start(uri: String): Boolean =
        try {
            host.startView(uri)
        } catch (e: RuntimeException) {
            false // ActivityNotFoundException, SecurityException, a context that is going away: all mean "cannot open it"
        }
}

/** One popup WebView's life: the first real URL it reports is routed, everything after that is ignored. */
class NewWindowSession(private val core: LinkCore) {
    private var done = false

    /** True when this call consumed the popup (the caller can throw the popup WebView away). */
    fun take(url: String?): Boolean {
        if (done || url.isNullOrBlank() || url == "about:blank") return false
        done = true
        core.onNewWindowTarget(url)
        return true
    }
}
