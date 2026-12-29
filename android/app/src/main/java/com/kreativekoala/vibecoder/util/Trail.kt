package com.kreativekoala.vibecoder.util

import com.kreativekoala.enjoy.SessionTrail

/**
 * VibeBuild's main actions for RatingKit-Android SessionTrail (owner request 2026-12-29): when someone answers "Enjoying VibeBuild?",
 * the answer carries the last action, its outcome, its error code and how long it took, plus install_hash. Memory only, no I/O.
 * Ids and short codes only: never a prompt, app content, an error message, a name or an email.
 */
object Trail {
    const val BUILD = "build"
    const val CHANGE = "change"
    const val EXPORT = "export"
    const val PUBLISH = "publish"
    const val QUICK_EDIT = "quick_edit"

    /** A change that came back as an answer in words (nothing changed): not a failure. */
    const val REPLY = "reply"
    /** Quick edit: the tapped element could not be edited without AI (server edit_result "not_editable"). */
    const val NOT_EDITABLE = "not_editable"

    fun ok(action: String, startedAtMs: Long) = SessionTrail.record(action, SessionTrail.OK, since(startedAtMs))

    fun failed(action: String, startedAtMs: Long, code: String?) = SessionTrail.record(action, SessionTrail.FAILED, since(startedAtMs), code)

    fun outcome(action: String, outcome: String, startedAtMs: Long, code: String? = null) = SessionTrail.record(action, outcome, since(startedAtMs), code)

    /**
     * Hook for the Android quick edit panel (behind QUICK_EDIT_ENABLED; server event `quick_edit` {edit_result, edit_parts,
     * duration_ms}). Call once per finished quick edit with the server's edit_result: "ok", "not_editable" or "failed".
     */
    fun quickEdit(editResult: String, durationMs: Long, errorCode: String? = null) {
        val outcome = when (editResult) {
            "ok", "applied", "saved" -> SessionTrail.OK
            NOT_EDITABLE -> NOT_EDITABLE
            else -> SessionTrail.FAILED
        }
        SessionTrail.record(QUICK_EDIT, outcome, durationMs, errorCode)
    }

    /** A short code for an exception: its HTTP status or its kind, never its message. */
    fun code(e: Throwable): String = when (e) {
        is retrofit2.HttpException -> "http_${e.code()}"
        is java.net.SocketTimeoutException -> "timeout"
        is java.net.UnknownHostException -> "no_connection"
        is java.net.ConnectException -> "connect"
        is javax.net.ssl.SSLException -> "ssl"
        is java.io.IOException -> "network"
        else -> (e.javaClass.simpleName.ifEmpty { "error" }).take(40).replace(Regex("[^A-Za-z0-9_.:-]"), "_")
    }

    private fun since(startedAtMs: Long): Long = if (startedAtMs > 0L) (System.currentTimeMillis() - startedAtMs).coerceAtLeast(0L) else 0L
}
