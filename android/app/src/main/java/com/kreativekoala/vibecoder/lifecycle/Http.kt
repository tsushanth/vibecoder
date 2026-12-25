package com.kreativekoala.vibecoder.lifecycle

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

data class HttpResult(val code: Int)

/** One HTTP POST. Throws [IOException] on a network failure. Injectable so the tests need no network. */
fun interface HttpPoster {
    @Throws(IOException::class)
    fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResult
}

/** Plain `HttpURLConnection`, no redirects, no cache (same approach as FailureReporter): no extra library. */
object UrlConnectionPoster : HttpPoster {
    override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResult {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = connectTimeoutMs
            conn.readTimeout = readTimeoutMs
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(body.size)
            for ((k, v) in headers) conn.setRequestProperty(k, v)
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            try {
                (if (code >= 400) conn.errorStream else conn.inputStream)?.use { s -> val buf = ByteArray(1024); while (s.read(buf) >= 0) { /* drain */ } }
            } catch (_: IOException) {
            }
            return HttpResult(code)
        } finally {
            conn.disconnect()
        }
    }
}

/** DELETED: HTTP 410, the server says this install id was deleted; the caller switches capture off on the device. */
enum class SendOutcome { SENT, RETRY_LATER, DROP, DELETED }

/**
 * POST {baseUrl}{path} with X-Report-Key. Never throws. https only (http for localhost tests); an empty URL or key means the
 * sender is not [configured] and sends nothing. 2xx = sent; 408/429/5xx/network = try again later; any other status (a rejected
 * key, an unknown app, a bad body) = [SendOutcome.DROP], so a rejection never turns into a request loop.
 */
class LifecycleSender(
    baseUrl: String,
    private val appKey: String,
    private val client: HttpPoster = UrlConnectionPoster,
) {
    private val base: String? = validBase(baseUrl)

    val configured: Boolean get() = base != null && appKey.isNotBlank()

    fun post(path: String, body: String): SendOutcome {
        val b = base ?: return SendOutcome.RETRY_LATER
        if (appKey.isBlank()) return SendOutcome.RETRY_LATER
        val bytes = (if (path == DELETE) body else withExtras(body)).toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_BODY_BYTES) return SendOutcome.DROP // the server refuses larger bodies
        return try {
            val r = client.post(
                b + path, mapOf("Content-Type" to "application/json; charset=utf-8", "X-Report-Key" to appKey), bytes, 8_000, 8_000,
            )
            when {
                r.code in 200..299 -> SendOutcome.SENT
                r.code == 408 || r.code == 429 || r.code in 500..599 -> SendOutcome.RETRY_LATER
                r.code == 410 -> SendOutcome.DELETED
                else -> SendOutcome.DROP
            }
        } catch (e: IOException) {
            SendOutcome.RETRY_LATER
        } catch (e: RuntimeException) {
            SendOutcome.RETRY_LATER
        }
    }

    companion object {
        const val HEARTBEAT = "/v1/heartbeat"
        const val SIGNAL = "/v1/signal"
        const val DELETE = "/v1/delete"
        const val MAX_BODY_BYTES = 4096

        /**
         * Top-level keys added to every heartbeat and signal body: RatingKit DeviceTags (device_model, sdk_int, installer,
         * is_test_lab, app_version_code, prtest, robot_suspect, robot_reason), so robots and test phones can be left out
         * (owner 2026-12-25). Set once in Application.onCreate; runs on the sending thread; never overrides a body key.
         */
        @Volatile var extras: (() -> Map<String, Any?>)? = null

        fun withExtras(body: String): String {
            val e = try { extras?.invoke() } catch (_: Throwable) { null }
            if (e.isNullOrEmpty()) return body
            return try {
                val o = org.json.JSONObject(body)
                for ((k, v) in e) if (!o.has(k)) o.put(k, v ?: org.json.JSONObject.NULL)
                o.toString()
            } catch (_: Throwable) { body }
        }

        /** The base URL without a trailing slash, or null when it is empty or not https (http only for localhost). */
        fun validBase(base: String): String? {
            val b = base.trim().trimEnd('/')
            if (b.isEmpty()) return null
            val uri = try { URI(b) } catch (e: Exception) { return null }
            val host = uri.host ?: return null
            val local = host == "localhost" || host == "127.0.0.1"
            if (uri.scheme != "https" && !(uri.scheme == "http" && local)) return null
            return b
        }
    }
}
