package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.AppVersion
import com.kreativekoala.vibecoder.data.model.SseEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A change keeps building on the server when the phone's connection drops (for example after a quick switch to another app).
 * Before reporting that as a failure, look in the version history for the new version.
 */
object TweakRecovery {
    const val POLL_MS = 5_000L
    const val GIVE_UP_MS = 180_000L
    /** Between the new version appearing and the server having saved the app that goes with it. */
    const val SETTLE_MS = 3_000L
    private const val ASK_TIMEOUT_MS = 8_000L
    private const val CHANGE_PREFIX = "Tweak:" // i18n-ok: the commit message the server writes, never shown

    /**
     * [tweak] with a lost connection replaced by the result, if the change landed. [versions] returns null when the history
     * could not be read; [bundle] returns the project's current app. Anything the stream itself concluded passes through.
     */
    fun recovering(tweak: Flow<SseEvent>, versions: suspend () -> List<AppVersion>?, bundle: suspend () -> String?): Flow<SseEvent> = flow {
        // What existed before the change was sent, so that only a version made by it counts.
        val before = ask(versions)?.map { it.sha }?.toSet()
        var lost: SseEvent.Error? = null
        tweak.collect { event ->
            if (event is SseEvent.Error && event.connectionLost) lost = event else emit(event)
        }
        val error = lost ?: return@flow
        val landed = if (before == null) null else awaitChange(before, versions, bundle)
        emit(if (landed != null) SseEvent.Result(bundle = landed) else error)
    }

    private suspend fun awaitChange(before: Set<String>, versions: suspend () -> List<AppVersion>?, bundle: suspend () -> String?): String? {
        var waited = 0L
        var seen = false
        while (true) {
            if (!seen && ask(versions)?.any { it.sha !in before && it.message.startsWith(CHANGE_PREFIX) } == true) {
                seen = true
                delay(SETTLE_MS)
            }
            if (seen) ask(bundle)?.takeIf { it.isNotEmpty() }?.let { return it }
            if (waited >= GIVE_UP_MS) return null
            delay(POLL_MS)
            waited += POLL_MS
        }
    }

    private suspend fun <T> ask(call: suspend () -> T?): T? = try {
        withTimeoutOrNull(ASK_TIMEOUT_MS) { call() }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }
}
