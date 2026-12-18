package com.kreativekoala.vibecoder.ui.preview

/**
 * Errors the app in the person's own preview threw, for the "Fix this" under it. They are read from the web view's console:
 * nothing is added to the page. The text is the app's own, so it is bounded here and treated as data by the server.
 */
object PreviewErrors {
    const val MAX = 5
    private const val MAX_CHARS = 300
    private const val SHORT = 120

    // browser messages, never shown translated: harmless ones, and what the preview itself causes
    private val NOISE = Regex("""ResizeObserver loop|^Uncaught Script error|NotAllowedError|AbortError|sandbox|app id unknown""", RegexOption.IGNORE_CASE) // i18n-ok
    private val UNPRINTABLE = Regex("[\\p{Cc}\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+") // i18n-ok

    /**
     * The error behind a console line of the app at [homeUrl], or null for anything else: the app's own logging, warnings, a page
     * on another host. "app id unknown" is the platform SDK in a preview of local files, which has no address of its own.
     */
    fun fromConsole(isError: Boolean, message: String?, sourceUrl: String?, homeUrl: String): String? {
        if (!isError || message == null || !message.startsWith("Uncaught")) return null // i18n-ok
        if (!isOwnPage(homeUrl, sourceUrl)) return null
        val flat = message.take(MAX_CHARS * 2).replace(UNPRINTABLE, " ").trim().take(MAX_CHARS)
        return flat.takeIf { !NOISE.containsMatchIn(it) }
    }

    /** [list] with one more error, without repeats and bounded. */
    fun add(list: List<String>, error: String): List<String> = if (list.size >= MAX || error in list) list else list + error

    /** One error as a short line for the card and the change. */
    fun short(error: String): String {
        val line = error.removePrefix("Uncaught ") // i18n-ok
        return if (line.length <= SHORT) line else line.take(SHORT - 1) + "…"
    }
}
