package com.kreativekoala.vibecoder.util

import android.content.Context
import androidx.annotation.StringRes
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.kreativekoala.vibecoder.R
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

/**
 * The API writes its error messages in English ("Rate limit exceeded. Try again in an hour.", the fair-use limit, "Description must be
 * under 2000 characters"). Shown as they are, they were the first English text a non-English user met (pilot 2026-11-28). The API now
 * sends a short `code` with every error; this maps the code to a translated string. Servers that do not send a code yet (and the
 * messages inside streamed error events) are recognised by their known English text. A message that is not recognised is shown as the
 * server wrote it, exactly as before this mapping existed (it can be actionable, e.g. "describe the idea without keys or outside
 * services", or a validation message); a generic translated message is used only when there is no text at all.
 */
object ServerErrorText {
    enum class Kind { FAIR_USE_DAILY, FAIR_USE_TWEAKS, RATE_LIMITED, PROMPT_TOO_LONG, PROMPT_LOOKS_LIKE_CODE, PROMPT_HAS_URL, BUILD_TIMEOUT, BUILD_FAILED, PLAN_UNAVAILABLE, AUTH_REQUIRED, OFFLINE, STREAM_ERROR, SERVER }

    /** A kind, the number its text needs, if any (a character or change limit), and the server's own text when nothing recognised it. */
    data class Classified(val kind: Kind, val number: Int? = null, val raw: String? = null)

    private const val MAX_RAW = 300

    private val gson = Gson()
    private val numberInText = Regex("""(\d{2,6})""")

    @StringRes
    fun resFor(kind: Kind): Int = when (kind) {
        Kind.FAIR_USE_DAILY -> R.string.err_fair_use_daily
        Kind.FAIR_USE_TWEAKS -> R.string.err_fair_use_tweaks
        Kind.RATE_LIMITED -> R.string.err_rate_limit
        Kind.PROMPT_TOO_LONG -> R.string.err_prompt_too_long
        Kind.PROMPT_LOOKS_LIKE_CODE -> R.string.err_prompt_no_code
        Kind.PROMPT_HAS_URL -> R.string.err_prompt_no_urls
        Kind.BUILD_TIMEOUT -> R.string.err_build_timeout
        Kind.BUILD_FAILED -> R.string.err_build_failed
        Kind.PLAN_UNAVAILABLE -> R.string.err_plan_unavailable
        Kind.AUTH_REQUIRED -> R.string.err_sign_in_generate
        Kind.OFFLINE -> R.string.err_offline
        Kind.STREAM_ERROR -> R.string.err_stream_error
        Kind.SERVER -> R.string.err_server_error
    }

    private fun byCode(code: String, scope: String?): Kind? = when (code.trim().lowercase()) {
        "fair_use_limit" -> if (scope == "tweaks_per_project") Kind.FAIR_USE_TWEAKS else Kind.FAIR_USE_DAILY
        "rate_limited" -> Kind.RATE_LIMITED
        "prompt_too_long" -> Kind.PROMPT_TOO_LONG
        "prompt_looks_like_code" -> Kind.PROMPT_LOOKS_LIKE_CODE
        "prompt_has_url" -> Kind.PROMPT_HAS_URL
        "build_timeout" -> Kind.BUILD_TIMEOUT
        "build_failed" -> Kind.BUILD_FAILED
        "plan_unavailable" -> Kind.PLAN_UNAVAILABLE
        "auth_required" -> Kind.AUTH_REQUIRED
        "server_error" -> Kind.SERVER
        else -> null
    }

    private fun byMessage(message: String): Kind? {
        val m = message.lowercase()
        return when {
            "fair-use limit" in m -> if ("tweak" in m) Kind.FAIR_USE_TWEAKS else Kind.FAIR_USE_DAILY
            "rate limit exceeded" in m || "too many" in m || "limit for now" in m -> Kind.RATE_LIMITED
            "must be under" in m && "character" in m -> Kind.PROMPT_TOO_LONG
            "pasting code" in m -> Kind.PROMPT_LOOKS_LIKE_CODE
            "pasting urls" in m -> Kind.PROMPT_HAS_URL
            "timed out" in m || "timeout" in m -> Kind.BUILD_TIMEOUT
            "planning is temporarily" in m -> Kind.PLAN_UNAVAILABLE
            "sign in" in m -> Kind.AUTH_REQUIRED
            "build failed" in m || "could not start your build" in m || "failed to generate" in m || "build server" in m || "server error" in m -> Kind.BUILD_FAILED
            else -> null
        }
    }

    /**
     * Which text an error needs. Order: the API's code, then the known English message, then the HTTP status. When none of them
     * says what the error is, the kind is [Kind.SERVER] and [Classified.raw] carries the server's text (if it sent any).
     */
    fun classify(status: Int?, code: String?, message: String?, scope: String? = null, limit: Int? = null): Classified {
        val byTheCode = code?.takeIf { it.isNotBlank() }?.let { byCode(it, scope) }
        val byText = message?.takeIf { it.isNotBlank() }?.let { byMessage(it) }
        // "server_error" is the code the API stamps on every 5xx body: it says nothing about WHICH failure, so a specific message wins over it
        // (and an unrecognised message is kept as text, e.g. "describe the idea without keys or outside services")
        val known = if (byTheCode == Kind.SERVER) byText else (byTheCode ?: byText)
        val kind = known ?: when (status) {
            429 -> Kind.RATE_LIMITED
            408, 504 -> Kind.BUILD_TIMEOUT
            401 -> Kind.AUTH_REQUIRED
            else -> Kind.SERVER
        }
        // nothing recognised the error: keep the server's own words rather than a generic "went wrong on our side"
        val raw = if (known == null && kind == Kind.SERVER) message?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_RAW) else null
        val number = limit ?: if (kind == Kind.PROMPT_TOO_LONG || kind == Kind.FAIR_USE_TWEAKS) message?.let { numberInText.find(it)?.value?.toIntOrNull() } else null
        return Classified(kind, if (kind == Kind.PROMPT_TOO_LONG) number ?: 2000 else number, raw)
    }

    private fun parse(body: String): JsonObject? = try { gson.fromJson(body, JsonObject::class.java) } catch (_: Exception) { null }
    private fun JsonObject.str(k: String): String? = get(k)?.takeIf { it.isJsonPrimitive }?.asString?.trim()?.takeIf { it.isNotEmpty() }
    private fun JsonObject.int(k: String): Int? = get(k)?.takeIf { it.isJsonPrimitive }?.runCatching { asInt }?.getOrNull()

    /** The classification of a non-2xx answer with its JSON body (any body, including HTML or nothing). */
    fun classifyHttp(status: Int, body: String): Classified {
        val obj = parse(body)
        return classify(status, obj?.str("code"), obj?.str("error") ?: obj?.str("message"), obj?.str("scope"), obj?.int("limit"))
    }

    fun text(context: Context, c: Classified): String =
        if (c.raw != null) c.raw
        else if (c.number != null && (c.kind == Kind.PROMPT_TOO_LONG || c.kind == Kind.FAIR_USE_TWEAKS)) context.appString(resFor(c.kind), c.number)
        else if (c.kind == Kind.FAIR_USE_TWEAKS) context.appString(R.string.err_fair_use_daily)
        else context.appString(resFor(c.kind))

    /** Text for a non-2xx HTTP answer. */
    fun fromHttp(context: Context, status: Int, body: String): String = text(context, classifyHttp(status, body))

    /** Text for the message of a streamed error event or a progress failure (English text from our own server). */
    fun fromMessage(context: Context, message: String?, code: String? = null): String = text(context, classify(null, code, message))

    /**
     * What a failed request or stream read means. Only connectivity problems (no host, no route, refused, TLS) are "offline"; a timeout
     * is a timeout (a long build stream can run out of read time while the phone is online); any other I/O or unexpected failure is a
     * plain stream error, never "check your internet" and never the exception text.
     */
    fun kindForException(e: Throwable): Kind = when (e) {
        is InterruptedIOException -> Kind.BUILD_TIMEOUT // includes SocketTimeoutException
        is UnknownHostException, is ConnectException, is NoRouteToHostException, is SSLException -> Kind.OFFLINE
        else -> Kind.STREAM_ERROR
    }

    fun fromException(context: Context, e: Throwable): String = context.appString(resFor(kindForException(e)))
}
