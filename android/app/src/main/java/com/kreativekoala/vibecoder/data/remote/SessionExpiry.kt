package com.kreativekoala.vibecoder.data.remote

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Our server refused the session (HTTP 401): the person has to sign in again. 2.8.24 release check: the app showed the
 * "Please sign in to ..." sentences on a dead session but never took the person to sign-in, so every retry failed the same way.
 *
 * The HTTP clients call [onResponse] for every answer; a 401 from our API marks [pending]. VibeBuildNavGraph takes the person to the
 * sign-in screen on top of where they were (nothing is popped, so a typed idea, a plan or an open app is still there after signing
 * in), then back. On the backend a 401 always means "sign in again" (verifyUser / generateAuth / actAs); the one exception is the
 * GitHub export, which answers 401 when GitHub refuses the person's GitHub token, so it is left out.
 */
object SessionExpiry {
    /** Answers that arrive this soon after a new sign-in were sent with the old session and are ignored. */
    const val GRACE_AFTER_SIGN_IN_MS = 10_000L

    private val _pending = MutableStateFlow(false)
    val pending: StateFlow<Boolean> = _pending.asStateFlow()

    @Volatile private var signedInAtMs = 0L

    fun isSessionRejected(code: Int, host: String, encodedPath: String): Boolean =
        code == 401 && SupabaseAccessTokenProvider.isApiHost(host) && !encodedPath.startsWith("/api/github")

    fun onResponse(code: Int, host: String, encodedPath: String, nowMs: Long = System.currentTimeMillis()) {
        if (!isSessionRejected(code, host, encodedPath)) return
        if (signedInAtMs > 0L && nowMs - signedInAtMs in 0 until GRACE_AFTER_SIGN_IN_MS) return
        _pending.value = true
    }

    /** The navigation has handled (or deliberately dropped) the refusal. */
    fun consume() { _pending.value = false }

    /** The person signed in again: drop refusals already on their way back from requests made with the old session. */
    fun signedIn(nowMs: Long = System.currentTimeMillis()) {
        signedInAtMs = nowMs
        _pending.value = false
    }

    /** Tests only. */
    internal fun reset() { signedInAtMs = 0L; _pending.value = false }
}
