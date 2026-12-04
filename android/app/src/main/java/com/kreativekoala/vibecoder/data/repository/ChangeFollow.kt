package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.local.SentChange
import com.kreativekoala.vibecoder.data.model.AppVersion
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.ChangeStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.withTimeoutOrNull
import java.time.OffsetDateTime

/** What is known about a change that was sent before the app was closed. */
sealed class ChangeNews {
    /** Still building on the server: keep showing that. */
    object StillRunning : ChangeNews()
    /** The app has the change. [notes] is null when only the version history could say so. */
    data class Applied(val notes: BuildNotes?) : ChangeNews()
    /** It was a question and was answered in words; nothing changed. */
    data class Answered(val reply: String) : ChangeNews()
    /** It did not go through: the words go back in the change box. */
    object Failed : ChangeNews()
    /** Nothing could be established (offline): ask again the next time. */
    object Unconfirmed : ChangeNews()
}

/**
 * A change keeps building on the server when the app is closed while it runs. On return, ask what became of it. The server
 * remembers (change-status); when it no longer does (restarted, or an older server) the version history is the evidence.
 */
object ChangeFollow {
    const val POLL_MS = 5_000L
    /** The longest this watches one change. */
    const val GIVE_UP_MS = 10 * 60_000L
    /** A change the server does not know about and that left no version this long after it was sent is not coming. */
    const val LOST_MS = 3 * 60_000L
    /** Between the new version appearing and the server having saved the app that goes with it. */
    const val SETTLE_MS = 3_000L
    private const val CLOCK_SLACK_MS = 2 * 60_000L
    private const val ASK_TIMEOUT_MS = 8_000L
    private const val CHANGE_PREFIX = "Tweak:" // i18n-ok: the commit message the server writes, never shown
    private const val MATCH_CHARS = 80

    fun follow(
        change: SentChange,
        status: suspend () -> ChangeStatus?,
        versions: suspend () -> List<AppVersion>?,
        now: () -> Long = System::currentTimeMillis
    ): Flow<ChangeNews> = flow {
        var waited = 0L
        var told = false
        while (true) {
            val said = ask(status)
            when (said?.state) {
                "applied", "unchanged" -> {
                    val notes = said.notes ?: com.kreativekoala.vibecoder.data.model.BuildNotes()
                    val full = if (said.state == "unchanged") notes.copy(unchanged = true) else notes
                    emit(ChangeNews.Applied(full.takeIf { it.hasContent })); return@flow
                }
                "answered" -> {
                    val reply = said.reply?.takeIf { it.isNotBlank() }
                    emit(if (reply != null) ChangeNews.Answered(reply) else ChangeNews.Failed); return@flow
                }
                "running" -> Unit
                else -> { // failed, unknown to the server, or the server could not be asked
                    val history = ask(versions)
                    if (history != null && landed(history, change)) {
                        delay(SETTLE_MS)
                        emit(ChangeNews.Applied(null)); return@flow
                    }
                    if (said?.state == "failed") { emit(ChangeNews.Failed); return@flow }
                    if (now() - change.sentAtMs >= LOST_MS) {
                        emit(if (said != null && history != null) ChangeNews.Failed else ChangeNews.Unconfirmed); return@flow
                    }
                }
            }
            if (waited >= GIVE_UP_MS) { emit(ChangeNews.Unconfirmed); return@flow }
            if (!told) { told = true; emit(ChangeNews.StillRunning) }
            delay(POLL_MS)
            waited += POLL_MS
        }
    }

    /** A version made by these words, no older than the moment they were sent (with room for a wrong phone clock). */
    fun landed(history: List<AppVersion>, change: SentChange): Boolean {
        val wanted = firstLine(change.words).take(MATCH_CHARS)
        if (wanted.isEmpty()) return false
        return history.any { v ->
            v.message.startsWith(CHANGE_PREFIX) &&
                firstLine(v.message.removePrefix(CHANGE_PREFIX)).startsWith(wanted) &&
                (timeOf(v.date) ?: 0L) >= change.sentAtMs - CLOCK_SLACK_MS
        }
    }

    private fun firstLine(s: String) = s.trim().lineSequence().firstOrNull()?.trim().orEmpty()

    private fun timeOf(date: String): Long? = try {
        OffsetDateTime.parse(date).toInstant().toEpochMilli()
    } catch (e: Exception) {
        null
    }

    private suspend fun <T> ask(call: suspend () -> T?): T? = try {
        withTimeoutOrNull(ASK_TIMEOUT_MS) { call() }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }
}
