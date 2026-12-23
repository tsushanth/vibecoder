package com.kreativekoala.vibecoder.ui.preview

import kotlinx.coroutines.delay

/**
 * Waits between asks for the history's length while it is still empty. Right after an app's first build its code repo (and so its
 * history) is made a moment after the build finishes: read at that moment the history is empty and the chip stayed hidden over a
 * history that listed v1 (2.8.3).
 */
val VERSION_COUNT_RETRY_DELAYS_MS = listOf(2_000L, 4_000L, 8_000L)

/**
 * The number of versions in the history list, as [fetch] gives it. An empty history is asked again after each of [retryDelaysMs]
 * (none: asked once). A failure of [fetch] is thrown to the caller.
 */
suspend fun readVersionCount(retryDelaysMs: List<Long> = VERSION_COUNT_RETRY_DELAYS_MS, fetch: suspend () -> Int): Int {
    var n = fetch()
    for (wait in retryDelaysMs) {
        if (n > 0) break
        delay(wait)
        n = fetch()
    }
    return n
}
