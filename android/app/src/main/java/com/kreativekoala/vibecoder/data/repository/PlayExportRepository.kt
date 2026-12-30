package com.kreativekoala.vibecoder.data.repository

import android.util.Base64
import com.google.gson.Gson
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import com.kreativekoala.vibecoder.data.model.AabExportRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.util.Constants
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.io.Reader
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** GET export-aab: the name to show, whether it is fixed, and this project's own default (the one com.vibebuild name allowed). */
data class PlayInfo(val packageName: String, val locked: Boolean, val defaultPackage: String?)

sealed class PlayExportResult {
    /** The zip was written to the temp file. [kind] "first" or "update". */
    data class Ok(val kind: String, val fileName: String, val bytes: Long) : PlayExportResult()
    data class Refused(val problem: PlayRules.Problem) : PlayExportResult()
}

/** Seam for unit tests. */
interface PlayApi {
    /** Null when it could not be read (no sign-in, switch off, no network). */
    suspend fun info(projectId: String): PlayInfo?
    /** Builds the bundle and writes the returned zip to [out]. The request (which may carry the key and its password) is never logged. */
    suspend fun export(projectId: String, body: AabExportRequest, out: File): PlayExportResult
}

/**
 * Download for Google Play (AAB_EXPORT_ENABLED). The export call is made with its own longer timeout: the server allows the build
 * worker 330 s. The answer's base64 zip is decoded straight into [out]; nothing of it is kept anywhere else.
 */
@Singleton
class PlayExportRepository @Inject constructor(
    private val api: VibeBuildApi,
    okHttpClient: OkHttpClient,
    private val gson: Gson
) : PlayApi {
    private val longClient: OkHttpClient = okHttpClient.newBuilder()
        .readTimeout(EXPORT_TIMEOUT_S, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .callTimeout(EXPORT_TIMEOUT_S + 30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false) // a second POST would start a second build
        .build()

    override suspend fun info(projectId: String): PlayInfo? = try {
        val r = api.getAabInfo(projectId)
        r.packageName?.takeIf { r.success == true }?.let { PlayInfo(it, r.locked == true, r.defaultPackage) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

    override suspend fun export(projectId: String, body: AabExportRequest, out: File): PlayExportResult = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url("${Constants.BASE_URL}api/projects/${java.net.URLEncoder.encode(projectId, "UTF-8")}/export-aab")
            .post(gson.toJson(body).toRequestBody("application/json".toMediaType()))
            .build()
        try {
            longClient.newCall(request).await().use { resp ->
                if (!resp.isSuccessful) {
                    // only the status and the server's short code are read, never its text
                    val code = PlanRetry.codeOf(runCatching { resp.body?.string() }.getOrNull())
                    return@withContext PlayExportResult.Refused(refusalFor(resp.code, code))
                }
                val reader = resp.body?.charStream() ?: return@withContext PlayExportResult.Refused(PlayRules.Problem.FAILED)
                readAnswer(reader, out)
            }
        } catch (e: CancellationException) {
            out.delete()
            throw e
        } catch (e: IOException) {
            out.delete()
            PlayExportResult.Refused(PlayRules.Problem.FAILED)
        } catch (e: Exception) {
            out.delete()
            PlayExportResult.Refused(PlayRules.Problem.FAILED)
        } catch (e: OutOfMemoryError) {
            out.delete()
            PlayExportResult.Refused(PlayRules.Problem.FAILED)
        }
    }

    companion object {
        const val EXPORT_TIMEOUT_S = 360L

        /** 401 (no sign-in) and anything without a known code read as the general failure. */
        fun refusalFor(status: Int, code: String?): PlayRules.Problem =
            if (code == null && status == 503) PlayRules.Problem.BUSY else PlayRules.problemForCode(code)

        /**
         * Reads { success, kind, file (base64 zip), fileName, ... } and writes the decoded zip to [out]. Anything without a file is
         * the general failure (and [out] is removed).
         */
        fun readAnswer(reader: Reader, out: File, decode: (String) -> ByteArray = { Base64.decode(it, Base64.DEFAULT) }): PlayExportResult {
            var success = false
            var kind = "first"
            var fileName: String? = null
            var written = -1L
            JsonReader(reader).use { j ->
                j.beginObject()
                while (j.hasNext()) {
                    when (j.nextName()) {
                        "success" -> success = if (j.peek() == JsonToken.BOOLEAN) j.nextBoolean() else { j.skipValue(); false }
                        "kind" -> kind = if (j.peek() == JsonToken.STRING) { if (j.nextString() == "update") "update" else "first" } else { j.skipValue(); "first" }
                        "fileName" -> fileName = if (j.peek() == JsonToken.STRING) j.nextString() else { j.skipValue(); null }
                        "file" -> if (j.peek() == JsonToken.STRING) {
                            val bytes = decode(j.nextString())
                            out.parentFile?.mkdirs()
                            out.writeBytes(bytes)
                            written = bytes.size.toLong()
                        } else j.skipValue()
                        else -> j.skipValue()
                    }
                }
                j.endObject()
            }
            if (!success || written <= 0) {
                out.delete()
                return PlayExportResult.Refused(PlayRules.Problem.FAILED)
            }
            return PlayExportResult.Ok(kind, PlayRules.safeFileName(fileName), written)
        }
    }
}

private suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    cont.invokeOnCancellation { runCatching { cancel() } }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) { if (cont.isActive) cont.resumeWithException(e) }
        override fun onResponse(call: Call, response: Response) { if (cont.isActive) cont.resume(response) else response.close() }
    })
}
