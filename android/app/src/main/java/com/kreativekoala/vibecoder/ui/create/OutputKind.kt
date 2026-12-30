package com.kreativekoala.vibecoder.ui.create

import java.io.File

/**
 * What a build made: an app, a slide deck or a dashboard. The finished screen's wording, its "start new" action and whether app
 * ideas show all follow this, on the first draw and after a restore alike. The server marks every project "web_app" (decks and
 * dashboards included), so it cannot say which one it is; what survives a restore is the kind saved with the chat and the
 * bundle's own files (the same markers the server uses: deck.json for a deck, dashboard.json + data.json for a dashboard).
 */
enum class OutputKind(val key: String) {
    APP("app"), SLIDES("slides"), DASHBOARD("dashboard");

    val isSlides get() = this == SLIDES
    val isDash get() = this == DASHBOARD

    companion object {
        const val DECK_FILE = "deck.json" // backend/lib/slidesDeck.js DECK_FILE
        const val DASH_SPEC_FILE = "dashboard.json"
        const val DASH_DATA_FILE = "data.json"

        fun of(slides: Boolean, dash: Boolean): OutputKind = when {
            dash -> DASHBOARD
            slides -> SLIDES
            else -> APP
        }

        fun fromKey(key: String?): OutputKind? = entries.firstOrNull { it.key == key }

        /** From the names of the bundle's top-level files (next to index.html). */
        fun fromFiles(names: Set<String>): OutputKind = when {
            DASH_SPEC_FILE in names && DASH_DATA_FILE in names -> DASHBOARD
            DECK_FILE in names -> SLIDES
            else -> APP
        }

        /**
         * The one decision used everywhere: the bundle's files when it is on hand (they are what was built, and they also cover
         * chats saved before the kind was), else the kind saved with the chat, else an app.
         */
        fun decide(savedKey: String?, bundleDir: File?): OutputKind {
            val files = bundleDir?.takeIf { it.isDirectory }?.list()?.toSet()
            if (files != null && files.contains("index.html")) {
                val fromBundle = fromFiles(files)
                if (fromBundle != APP) return fromBundle
            }
            return fromKey(savedKey) ?: APP
        }
    }
}
