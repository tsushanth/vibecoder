package com.kreativekoala.vibecoder.ui.preview

// Pure URL routing policy for the WebViews that show a generated app (no Android classes, so it runs in plain JVM unit tests).
// The same file is kept, byte for byte apart from this package line, in worker/apk-template (the exported APK shell);
// worker/test/apk/linkPolicy.test.mjs fails if the two drift apart.

sealed class UrlAction {
    /** Let the WebView load the URL it was given (the app's own pages, in-page schemes, web pages inside a frame). */
    object LoadInApp : UrlAction()

    /** Load [url] in the app instead of the URL the WebView was given (an intent: link that points at the app's own origin). */
    data class Navigate(val url: String) : UrlAction()

    /** Hand [uri] to the system with ACTION_VIEW; if nothing handles it try [fallbackUri] the same way. */
    data class OpenExternal(val uri: String, val fallbackUri: String? = null) : UrlAction()

    /** Do nothing: unknown or unsafe target. The page stays exactly as it is. */
    object Ignore : UrlAction()
}

object UrlPolicy {
    private const val MAX_URL_LENGTH = 16384

    // Schemes a page may hand to another app. Anything else (market:, content:, file:, android-app:, ftp:, ...) is dropped.
    private val SYSTEM_SCHEMES = setOf("tel", "mailto", "sms", "smsto", "whatsapp", "upi", "geo")
    private val IN_PAGE_SCHEMES = setOf("about", "javascript", "data", "blob")
    private val SCHEME = Regex("^([A-Za-z][A-Za-z0-9+.-]*):")

    /**
     * A page asked for a new window (window.open, target=_blank). Same rules, but only http(s) pages and the app's own files may be
     * loaded into the app's WebView: an app-initiated load of data:, blob:, about: or javascript: would skip the browser's block on
     * page-initiated top-level data: navigation, so any frame could replace the app page after a tap.
     */
    fun decideNewWindow(url: String?, appHost: String?, fileRoot: String?): UrlAction {
        val a = decide(url, appHost, fileRoot, true)
        if (a !is UrlAction.LoadInApp) return a
        val u = url!!.trim()
        val scheme = SCHEME.find(u)?.groupValues?.get(1)?.lowercase()
        return if (scheme == "http" || scheme == "https" || scheme == "file") UrlAction.Navigate(u) else UrlAction.Ignore
    }

    /**
     * @param appHost host the app is served from (null in file mode); its https pages stay in the app.
     * @param fileRoot prefix a file: URL must start with to stay in the app (null = no file: URLs).
     * @param isMainFrame false for iframes: web pages load, but a frame can never launch another app.
     */
    fun decide(url: String?, appHost: String?, fileRoot: String?, isMainFrame: Boolean = true): UrlAction {
        val u = url?.trim() ?: return UrlAction.Ignore
        if (u.isEmpty() || u.length > MAX_URL_LENGTH || u.any { it < ' ' || it == '\u007f' }) return UrlAction.Ignore
        val scheme = SCHEME.find(u)?.groupValues?.get(1)?.lowercase() ?: return UrlAction.Ignore
        return when {
            scheme == "http" || scheme == "https" -> web(u, appHost, isMainFrame)
            scheme == "file" -> if (fileRoot != null && isUnderRoot(u, fileRoot)) UrlAction.LoadInApp else UrlAction.Ignore
            scheme in IN_PAGE_SCHEMES -> UrlAction.LoadInApp
            !isMainFrame -> UrlAction.Ignore
            scheme in SYSTEM_SCHEMES -> {
                // the scheme is lower-cased: intent filters match it case-sensitively
                val normalized = scheme + u.substring(u.indexOf(':'))
                UrlAction.OpenExternal(normalized, webEquivalent(scheme, normalized))
            }
            scheme == "intent" -> fromIntentUri(u, appHost)
            else -> UrlAction.Ignore
        }
    }

    private fun web(u: String, appHost: String?, isMainFrame: Boolean): UrlAction {
        if (!isMainFrame) return UrlAction.LoadInApp
        val host = hostOf(u)
        return if (appHost != null && host != null && host == appHost.lowercase().trimEnd('.')) UrlAction.LoadInApp
        else UrlAction.OpenExternal(u)
    }

    // Host of an http(s) URL the way the browser reads it: backslash counts as a slash, user info is dropped, port is dropped.
    private fun hostOf(u: String): String? {
        val rest = u.substring(u.indexOf(':') + 1).trimStart('/', '\\')
        val authority = rest.takeWhile { it != '/' && it != '\\' && it != '?' && it != '#' }.substringAfterLast('@')
        val host = if (authority.startsWith("[")) authority.substringBefore(']') + "]" else authority.substringBefore(':')
        return host.lowercase().trimEnd('.').ifEmpty { null }
    }

    private fun isUnderRoot(u: String, root: String): Boolean {
        if (!u.startsWith(root)) return false
        val lower = u.lowercase()
        return !lower.contains("..") && !lower.contains("%2e") && !lower.contains("%2f") && !lower.contains("%5c")
    }

    // Only whatsapp://send has a web page that does the same thing, for phones without the app.
    private fun webEquivalent(scheme: String, u: String): String? {
        if (scheme != "whatsapp") return null
        val afterScheme = u.substring(u.indexOf(':') + 1)
        return if (afterScheme.startsWith("//send/") || afterScheme.startsWith("//send?")) "https://api.whatsapp.com/" + afterScheme.removePrefix("//") else null
    }

    // Chrome-style intent: link. The intent is never built from it: only the scheme parameter is read, the target is rebuilt
    // as <scheme>:<rest> and goes back through the allowlist, so component, package, selector, action and extras are ignored.
    private fun fromIntentUri(u: String, appHost: String?): UrlAction {
        val marker = u.indexOf("#Intent;")
        if (marker < 0) return UrlAction.Ignore
        val rest = u.substring("intent:".length, marker)
        var scheme: String? = null
        var fallback: String? = null
        for (part in u.substring(marker + "#Intent;".length).split(';')) {
            if (part == "end") break
            when {
                part.startsWith("scheme=") && scheme == null -> scheme = part.removePrefix("scheme=").lowercase()
                part.startsWith("S.browser_fallback_url=") && fallback == null -> fallback = decodePercent(part.removePrefix("S.browser_fallback_url="))
            }
        }
        val fallbackAction = fallback?.let { webOnly(it, appHost) }
        val s = scheme
        if (s == null || s.isEmpty() || (s !in SYSTEM_SCHEMES && s != "http" && s != "https")) return fallbackAction ?: UrlAction.Ignore
        val target = "$s:$rest"
        return when (val a = decide(target, appHost, null, true)) {
            is UrlAction.OpenExternal -> a.copy(fallbackUri = (fallbackAction as? UrlAction.OpenExternal)?.uri ?: a.fallbackUri)
            is UrlAction.LoadInApp -> UrlAction.Navigate(target) // own origin: load the rebuilt URL, the WebView cannot load intent:
            else -> a
        }
    }

    // A browser fallback is honoured only when it is a plain http(s) address.
    private fun webOnly(u: String, appHost: String?): UrlAction? {
        val s = SCHEME.find(u.trim())?.groupValues?.get(1)?.lowercase()
        if (s != "http" && s != "https") return null
        return when (val a = decide(u, appHost, null, true)) {
            is UrlAction.LoadInApp -> UrlAction.Navigate(u.trim())
            else -> a
        }
    }

    private fun decodePercent(s: String): String? {
        return try {
            java.net.URLDecoder.decode(s.replace("+", "%2B"), "UTF-8")
        } catch (e: IllegalArgumentException) {
            null
        }
    }
}
