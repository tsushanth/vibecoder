package com.kreativekoala.vibecoder.ui.create

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import com.kreativekoala.vibecoder.data.model.DataFile
import com.kreativekoala.vibecoder.data.repository.DashRules

/** Reads a spreadsheet picked with the system picker (no storage permission): checked by name and size (5 MB), then base64. */
object DataFileReader {
    sealed class Read {
        data class Ok(val file: DataFile) : Read()
        data class Refused(val problem: DashRules.Problem) : Read()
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
        DashRules.check(fileName, size)?.let { return Read.Refused(it) }
        return try {
            val input = resolver.openInputStream(uri) ?: return Read.Refused(DashRules.Problem.UNREADABLE)
            val bytes = input.use { SourceDocReader.capped(it, DashRules.MAX_BYTES) } ?: return Read.Refused(DashRules.Problem.TOO_LARGE)
            if (bytes.isEmpty()) Read.Refused(DashRules.Problem.EMPTY)
            else Read.Ok(DataFile(name = fileName!!.trim(), data = Base64.encodeToString(bytes, Base64.NO_WRAP)))
        } catch (_: Exception) {
            Read.Refused(DashRules.Problem.UNREADABLE)
        } catch (_: OutOfMemoryError) {
            Read.Refused(DashRules.Problem.TOO_LARGE)
        }
    }
}
