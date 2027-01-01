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

enum class SlidesFormat(val mime: String, val ext: String) {
    PPTX("application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"),
    PDF("application/pdf", "pdf")
}

/** How a deck download ended, in the terms the screen needs. */
enum class SlidesResult { OK, NOT_DECK, PDF_FAILED, NETWORK, FAILED, SIGN_IN }

/** Seam for unit tests. */
interface SlidesApi {
    /** True when the project is a deck; false when it is not, or the server does not offer slides; null when it could not be asked. */
    suspend fun isDeck(projectId: String): Boolean?
    /** Writes the file to [out] (the caller opens and closes it). */
    suspend fun download(projectId: String, format: SlidesFormat, out: OutputStream): SlidesResult
}

@Singleton
class SlidesRepository @Inject constructor(private val api: VibeBuildApi) : SlidesApi {

    override suspend fun isDeck(projectId: String): Boolean? = try {
        api.getSlidesInfo(projectId).isDeck == true
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        if (e.code() == 404 || e.code() == 403) false else null
    } catch (e: Exception) {
        null
    }

    override suspend fun download(projectId: String, format: SlidesFormat, out: OutputStream): SlidesResult = try {
        withContext(Dispatchers.IO) {
            val body = if (format == SlidesFormat.PDF) api.downloadSlidesPdf(projectId) else api.downloadSlidesPptx(projectId)
            body.use { b -> b.byteStream().use { it.copyTo(out) } }
        }
        SlidesResult.OK
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        mapHttp(format, e.code(), runCatching { e.response()?.errorBody()?.string() }.getOrNull())
    } catch (e: IOException) {
        if (format == SlidesFormat.PDF) SlidesResult.PDF_FAILED else SlidesResult.NETWORK
    } catch (e: Exception) {
        if (format == SlidesFormat.PDF) SlidesResult.PDF_FAILED else SlidesResult.FAILED
    }

    companion object {
        /** Only the status and the server's short code are read, never its text. Any PDF failure but "not a deck" is the PDF error. */
        fun mapHttp(format: SlidesFormat, status: Int, body: String?): SlidesResult {
            val code = PlanRetry.codeOf(body)
            return when {
                code == "not_a_deck" -> SlidesResult.NOT_DECK
                status == 401 -> SlidesResult.SIGN_IN // the session ended: "Try again" would fail the same way
                format == SlidesFormat.PDF -> SlidesResult.PDF_FAILED
                else -> SlidesResult.FAILED
            }
        }

        /** A file name that cannot carry a path or odd characters, whatever the title holds. */
        fun fileName(title: String?, format: SlidesFormat): String {
            val slug = (title ?: "").lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40)
            return "${slug.ifEmpty { "slides" }}.${format.ext}"
        }
    }
}
