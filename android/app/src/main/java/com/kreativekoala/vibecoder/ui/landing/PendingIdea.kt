package com.kreativekoala.vibecoder.ui.landing

import android.content.Context
import com.kreativekoala.vibecoder.ui.create.PromptLimit

/**
 * The app idea typed on the landing screen before sign-up (activation push 2026-12-27). It stays on this phone only (app
 * preferences) until the person has signed in; the Create screen then takes it once and starts the build with it, the same as if
 * it had been typed there. Nothing is sent before sign-in. An idea older than [MAX_AGE_MS] is dropped rather than built by surprise.
 */
class PendingIdea(private val store: Store) {
    interface Store {
        fun read(): Pair<String, Long>?
        fun write(text: String, savedAtMs: Long)
        fun clear()
    }

    /** Keeps [text] (trimmed, within the description limit); blank text clears what was kept. */
    fun save(text: String, nowMs: Long) {
        val clean = PromptLimit.apply("", text.trim()).text.trim()
        if (clean.isEmpty()) store.clear() else store.write(clean, nowMs)
    }

    fun has(nowMs: Long): Boolean = peek(nowMs) != null

    /** The kept idea, without removing it; null when none or too old. */
    fun peek(nowMs: Long): String? {
        val (text, at) = store.read() ?: return null
        if (text.isBlank() || nowMs - at > MAX_AGE_MS || nowMs < at - CLOCK_SLACK_MS) return null
        return text
    }

    /** Returns the kept idea and forgets it (an old one is forgotten too). */
    fun take(nowMs: Long): String? {
        val idea = peek(nowMs)
        store.clear()
        return idea
    }

    companion object {
        const val MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000
        private const val CLOCK_SLACK_MS = 10L * 60 * 1000
        private const val PREFS = "pending_idea"

        fun of(context: Context): PendingIdea {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return PendingIdea(object : Store {
                override fun read(): Pair<String, Long>? {
                    val t = prefs.getString("text", null) ?: return null
                    return t to prefs.getLong("at", 0L)
                }
                override fun write(text: String, savedAtMs: Long) { prefs.edit().putString("text", text).putLong("at", savedAtMs).apply() }
                override fun clear() { prefs.edit().clear().apply() }
            })
        }
    }
}
