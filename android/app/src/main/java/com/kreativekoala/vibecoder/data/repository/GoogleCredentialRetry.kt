package com.kreativekoala.vibecoder.data.repository

import androidx.credentials.exceptions.NoCredentialException
import kotlinx.coroutines.delay

/**
 * The first "Sign in with Google" right after install can answer "no credential" although the phone has a Google account (Play
 * services is still getting the Google ID provider ready; the second tap works, phone test 29 Dec on 2.8.18). So on
 * [NoCredentialException]: wait a moment and ask once more the same way, then once with the "Sign in with Google" button flow,
 * which always opens Google's own account sheet. Only if all of them say "no credential" does the person see the message.
 * Any other failure (cancelled, network, ...) is passed on at once, never retried.
 */
object GoogleCredentialRetry {
    const val RETRY_DELAY_MS = 600L

    suspend fun <T> get(
        idOption: suspend () -> T,
        buttonFlow: suspend () -> T,
        retryDelayMs: Long = RETRY_DELAY_MS,
        wait: suspend (Long) -> Unit = { delay(it) },
    ): T {
        try {
            return idOption()
        } catch (_: NoCredentialException) {
            // first try after install: fall through to the second
        }
        wait(retryDelayMs)
        try {
            return idOption()
        } catch (_: NoCredentialException) {
            // still nothing: Google's account sheet
        }
        return buttonFlow()
    }
}
