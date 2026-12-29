package com.kreativekoala.vibecoder.ui.create

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import com.kreativekoala.vibecoder.data.model.SourceDoc
import com.kreativekoala.vibecoder.data.repository.SourceDocRules
import java.io.InputStream

/** Reads a document picked with the system picker (no storage permission): checked by name and size, then base64. */
object SourceDocReader {
    sealed class Read {
        data class Ok(val doc: SourceDoc) : Read()
        data class Refused(val problem: SourceDocRules.Problem) : Read()
    }

    fun read(resolver: ContentResolver, uri: Uri): Read {
        var name: String? = null
        var size: Long? = null
        runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !c.isNull(it) }?.let { name = c.getString(it) }
                    c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
                }
            }
        }
        val fileName = name ?: uri.lastPathSegment
        SourceDocRules.check(fileName, size)?.let { return Read.Refused(it) }
        return try {
            val bytes = resolver.openInputStream(uri)?.use { capped(it) } ?: return Read.Refused(SourceDocRules.Problem.UNREADABLE)
            when {
                bytes == null -> Read.Refused(SourceDocRules.Problem.TOO_LARGE)
                bytes.isEmpty() -> Read.Refused(SourceDocRules.Problem.EMPTY)
                else -> Read.Ok(SourceDoc(name = fileName!!.trim(), data = Base64.encodeToString(bytes, Base64.NO_WRAP)))
            }
        } catch (_: Exception) {
            Read.Refused(SourceDocRules.Problem.UNREADABLE)
        } catch (_: OutOfMemoryError) {
            Read.Refused(SourceDocRules.Problem.TOO_LARGE)
        }
    }

    /** The whole stream, or null as soon as it is over the limit (a provider may not report the size, or report it wrong). */
    internal fun capped(input: InputStream, max: Long = SourceDocRules.MAX_BYTES): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            total += n
            if (total > max) return null
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }
}
