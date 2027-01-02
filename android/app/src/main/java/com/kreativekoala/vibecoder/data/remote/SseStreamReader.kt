package com.kreativekoala.vibecoder.data.remote

import android.content.Context
import android.util.Log
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.util.Constants
import com.kreativekoala.vibecoder.util.appString
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flowOn
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.ConnectException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/** The text shown for a non-200 answer to a streaming request. */
object SseHttpErrors {
    private val gson = Gson()

    /** Whether [e] broke a request that may have reached the server (not one that never found it). */
    fun lostConnection(e: Exception): Boolean = e is IOException && e !is UnknownHostException && e !is ConnectException
    const val RATE_LIMIT_FALLBACK = "You've reached the limit for now. Please try again a little later." // i18n-ok: English default; the app passes err_rate_limit

    /** The server's own message from a JSON body ("error", then "message"), or null if the body has none. */
    fun serverMessage(body: String): String? = try {
        val obj = gson.fromJson(body, JsonObject::class.java)
        listOf("error", "message").firstNotNullOfOrNull { k ->
            obj?.get(k)?.takeIf { it.isJsonPrimitive }?.asString?.trim()?.takeIf { it.isNotEmpty() }
        }
    } catch (_: Exception) {
        null
    }

    /**
     * HTTP 429 is the fair-use limit: show the server's message plainly (never a paywall, never the status code). Other statuses
     * keep the "HTTP code: message" form.
     */
    fun message(code: Int, body: String, rateLimitFallback: String = RATE_LIMIT_FALLBACK): String {
        val server = serverMessage(body)
        return if (code == 429) server ?: rateLimitFallback else "HTTP $code: ${server ?: body}"
    }
}

@Singleton
class SseStreamReader @Inject constructor(
    @ApplicationContext private val appContext: Context
) {

    // Connect timeout and the no-network check: see NetworkConfig. The long read timeout is what builds and changes need.
    private val sseClient = OkHttpClient.Builder()
        .addInterceptor(OfflineInterceptor.forContext(appContext))
        .connectTimeout(NetworkConfig.CONNECT_TIMEOUT_S, TimeUnit.SECONDS)
        .readTimeout(Constants.SSE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS) // Send HTTP/2 PING frames to keep connection alive through load balancers
        .retryOnConnectionFailure(true)
        .build()

    private val gson = Gson()

    /** [requireResult]: a stream that ends without a result, a reply or an error counts as a lost connection. */
    fun stream(url: String, jsonBody: String, authToken: String? = null, requireResult: Boolean = false): Flow<SseEvent> = callbackFlow {
        val requestBody = jsonBody.toRequestBody("application/json".toMediaType())
        val requestBuilder = Request.Builder()
            .url(url)
            .post(requestBody)
            .addHeader("Accept", "text/event-stream")
            .addHeader("x-platform", "android")
            .addHeader("x-app-version", BuildConfig.VERSION_NAME)
        com.kreativekoala.enjoy.SessionTrail.installHash()?.let { requestBuilder.addHeader("x-install-hash", it) }

        if (authToken != null) {
            requestBuilder.addHeader("Authorization", "Bearer $authToken")
        }

        val request = requestBuilder.build()
        val call = sseClient.newCall(request)

        Log.d("SSE", "Starting SSE stream: $url")
        Log.d("SSE", "Body: ${jsonBody.length} chars") // never the body itself: it can carry an attached document

        try {
            val response = call.execute()
            Log.d("SSE", "Response code: ${response.code}, content-type: ${response.header("Content-Type")}")

            if (!response.isSuccessful) {
                SessionExpiry.onResponse(response.code, request.url.host, request.url.encodedPath)
                val errorBody = response.body?.string() ?: "Unknown error"
                Log.e("SSE", "HTTP error ${response.code}: $errorBody")
                // a refused document (400/413 { code: source_* }) is said in the app's language
                val docProblem = com.kreativekoala.vibecoder.data.repository.SourceDocRules.problemForCode(
                    com.kreativekoala.vibecoder.data.repository.PlanRetry.codeOf(errorBody)
                )
                // a refused spreadsheet (400/413 { code: data_* }) likewise
                val dashProblem = com.kreativekoala.vibecoder.data.repository.DashRules.problemForCode(
                    com.kreativekoala.vibecoder.data.repository.PlanRetry.codeOf(errorBody)
                )
                val text = docProblem?.let { appContext.appString(com.kreativekoala.vibecoder.data.repository.SourceDocRules.message(it)) }
                    ?: dashProblem?.let { appContext.appString(com.kreativekoala.vibecoder.data.repository.DashRules.message(it)) }
                    ?: SseHttpErrors.message(response.code, errorBody, appContext.appString(R.string.err_rate_limit))
                trySend(SseEvent.Error(text, httpStatus = response.code))
                close()
                return@callbackFlow
            }

            val inputStream = response.body?.byteStream()
            if (inputStream == null) {
                trySend(SseEvent.Error(appContext.appString(R.string.err_stream_empty)))
                close()
                return@callbackFlow
            }

            val reader = BufferedReader(InputStreamReader(inputStream))
            var line: String?
            var concluded = false

            while (reader.readLine().also { line = it } != null) {
                val currentLine = line ?: continue

                if (currentLine.startsWith("data: ")) {
                    val jsonStr = currentLine.removePrefix("data: ").trim()
                    if (jsonStr.isNotEmpty()) {
                        Log.d("SSE", "Event: $jsonStr")
                        val event = parseEvent(jsonStr)
                        if (event != null) {
                            trySend(event)
                            if (event.concludes()) {
                                concluded = true
                                break
                            }
                        } else {
                            Log.w("SSE", "Failed to parse event: $jsonStr")
                        }
                    }
                } else if (currentLine.isNotBlank()) {
                    // Some SSE implementations send raw JSON without "data: " prefix
                    val jsonStr = currentLine.trim()
                    if (jsonStr.startsWith("{")) {
                        Log.d("SSE", "Raw JSON line: $jsonStr")
                        val event = parseEvent(jsonStr)
                        if (event != null) {
                            trySend(event)
                            if (event.concludes()) {
                                concluded = true
                                break
                            }
                        }
                    }
                }
            }

            reader.close()
            response.close()
            Log.d("SSE", "Stream completed normally")
            if (requireResult && !concluded && !call.isCanceled()) {
                trySend(SseEvent.Error(appContext.appString(R.string.err_stream_error), connectionLost = true))
            }
        } catch (e: Exception) {
            Log.e("SSE", "Stream error: ${e.message}", e)
            if (!call.isCanceled()) {
                // never e.message ("Unable to resolve host ...", "timeout"): offline says check the connection (FailureText)
                trySend(SseEvent.Error(com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e), connectionLost = SseHttpErrors.lostConnection(e)))
            }
        }

        close()
        awaitClose { call.cancel() }
        // Unbounded: events are sent with trySend, so a bounded buffer drops whatever arrives while it is full, and in a burst that
        // can be the result or the error that ends the stream.
    }.buffer(Channel.UNLIMITED).flowOn(Dispatchers.IO)

    /** The events after which the server has nothing more to say. */
    private fun SseEvent.concludes() = this is SseEvent.Result || this is SseEvent.Reply || this is SseEvent.Error

    /** The build server could not take the request: the app says so in its own words. */
    private fun JsonObject.saysBusy() = get("systemBusy")?.takeIf { it.isJsonPrimitive }?.asBoolean == true

    /** The slides errors the server sends in English, in the app's language; other text as it is. */
    private fun localized(message: String): String =
        (com.kreativekoala.vibecoder.data.repository.SlidesText.resFor(message) ?: com.kreativekoala.vibecoder.data.repository.DashRules.resForServerLine(message))
            ?.let { appContext.appString(it) } ?: message

    private fun parseEvent(json: String): SseEvent? {
        return try {
            val obj = gson.fromJson(json, JsonObject::class.java)
            val type = obj.get("type")?.asString

            when (type) {
                "queued" -> gson.fromJson(json, SseEvent.Queued::class.java)
                "status" -> gson.fromJson(json, SseEvent.Status::class.java)
                "result" -> gson.fromJson(json, SseEvent.Result::class.java)
                "reply" -> obj.get("reply")?.takeIf { it.isJsonPrimitive }?.asString?.trim()?.takeIf { it.isNotEmpty() }
                    ?.let { SseEvent.Reply(it) } ?: SseEvent.Error(appContext.appString(R.string.err_unknown))
                "error" -> SseEvent.Error(
                    obj.get("error")?.asString?.let(::localized) ?: appContext.appString(R.string.err_unknown),
                    systemBusy = obj.saysBusy()
                )
                else -> {
                    when {
                        obj.has("bundle") -> gson.fromJson(json, SseEvent.Result::class.java)
                        obj.has("phase") || obj.has("progressPercent") || obj.has("progress_percent") || obj.has("message") ->
                            gson.fromJson(json, SseEvent.Status::class.java)
                        obj.has("error") -> SseEvent.Error(localized(obj.get("error").asString), systemBusy = obj.saysBusy())
                        else -> {
                            Log.w("SSE", "Unknown event type: $type, keys: ${obj.keySet()}")
                            null
                        }
                    }
                }
            }
        } catch (e: Exception) {
            Log.e("SSE", "Parse error for: $json", e)
            null
        }
    }
}
