package com.kreativekoala.vibecoder.data.local

import android.content.Context

/** A change that was sent and whose end this phone has not seen. */
data class SentChange(val words: String, val sentAtMs: Long)

/**
 * The words of a change that has not been seen to succeed, per project. Kept from the moment it is sent until its result
 * arrives, so they are still there after an error, a closed screen or the system ending the app in the background. The time
 * of sending is kept with them until the phone learns how the change ended, so that on return it can ask what became of it.
 */
object UnsentTweak {
    private const val PREFS = "unsent_tweaks"
    private const val SENT = "sent:"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun keep(context: Context, projectId: String, text: String, nowMs: Long = System.currentTimeMillis()) =
        prefs(context).edit().putString(projectId, text).putLong(SENT + projectId, nowMs).apply()

    fun forget(context: Context, projectId: String) = prefs(context).edit().remove(projectId).remove(SENT + projectId).apply()

    /** The change is known to have ended without success: the words stay for the change box, nothing is left to ask about. */
    fun settled(context: Context, projectId: String) = prefs(context).edit().remove(SENT + projectId).apply()

    fun of(context: Context, projectId: String): String? = prefs(context).getString(projectId, null)?.takeIf { it.isNotBlank() }

    /** The change whose end is still unknown, if there is one. */
    fun inFlight(context: Context, projectId: String): SentChange? {
        val words = of(context, projectId) ?: return null
        val at = prefs(context).getLong(SENT + projectId, 0L)
        return if (at > 0L) SentChange(words, at) else null
    }
}
