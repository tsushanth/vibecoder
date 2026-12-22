package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import java.io.IOException
import java.io.OutputStream
import javax.inject.Inject
import javax.inject.Singleton

/** One file of the code view. [content] is null for a picture, a binary file or a text file too large to send. */
data class CodeFile(val path: String, val size: Long, val content: String?, val tooLarge: Boolean)

data class CodeListing(val files: List<CodeFile>, val skippedCount: Int)

/** What can go wrong, in the terms the screen needs. */
enum class CodeFailure { SIGN_IN, HIDDEN, NO_FILES, BUSY, RATE_LIMITED, UNREADABLE, UNAVAILABLE, NETWORK, OTHER }

sealed class CodeResult<out T> {
    data class Ok<T>(val value: T) : CodeResult<T>()
    data class Failed(val failure: CodeFailure) : CodeResult<Nothing>()
}

/** Seam for unit tests. */
interface CodeApi {
    suspend fun list(projectId: String): CodeResult<CodeListing>
    /** Writes the ZIP to [out] (the caller opens and closes it). Ok carries the byte count. */
    suspend fun download(projectId: String, out: OutputStream): CodeResult<Long>
}

@Singleton
class CodeRepository @Inject constructor(private val api: VibeBuildApi) : CodeApi {

    override suspend fun list(projectId: String): CodeResult<CodeListing> = call {
        val r = api.getCode(projectId)
        val files = r.files.orEmpty().mapNotNull { f ->
            val path = f.path?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            CodeFile(path, f.size ?: 0L, f.content, f.tooLarge == true)
        }
        CodeListing(files, (r.skippedCount ?: 0).coerceAtLeast(0))
    }

    override suspend fun download(projectId: String, out: OutputStream): CodeResult<Long> = call {
        withContext(Dispatchers.IO) { api.downloadCode(projectId).use { body -> body.byteStream().use { it.copyTo(out) } } }
    }

    private suspend fun <T> call(block: suspend () -> T): CodeResult<T> = try {
        CodeResult.Ok(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        CodeResult.Failed(mapHttp(e.code(), runCatching { e.response()?.errorBody()?.string() }.getOrNull()))
    } catch (e: IOException) {
        CodeResult.Failed(CodeFailure.NETWORK)
    } catch (e: Exception) {
        CodeResult.Failed(CodeFailure.OTHER)
    }

    companion object {
        /** Mirrors the web app's codeErrorKey: only the status and the server's short code are used, never its text. */
        fun mapHttp(status: Int, body: String?): CodeFailure {
            val code = body?.let { Regex("\"code\"\\s*:\\s*\"([a-z_]{1,40})\"").find(it)?.groupValues?.get(1) }
            return when {
                status == 401 -> CodeFailure.SIGN_IN
                code == "busy" -> CodeFailure.BUSY
                status == 404 && code == "no_files" -> CodeFailure.NO_FILES
                status == 404 || status == 403 -> CodeFailure.HIDDEN
                status == 429 -> CodeFailure.RATE_LIMITED
                status == 422 -> CodeFailure.UNREADABLE
                status == 502 || status == 503 || status == 504 -> CodeFailure.UNAVAILABLE
                else -> CodeFailure.OTHER
            }
        }

        /** A file name that cannot carry a path or odd characters, whatever the title holds (same rule as the web app). */
        fun zipFileName(title: String?): String {
            val slug = (title ?: "").lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40)
            return "${slug.ifEmpty { "app" }}.zip"
        }
    }
}
