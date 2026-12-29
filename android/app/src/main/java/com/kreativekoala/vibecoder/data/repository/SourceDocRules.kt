package com.kreativekoala.vibecoder.data.repository

import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.R

/**
 * "Attach a document": what the app accepts before sending (the server's own limits, backend/lib/sourceDoc.js), and the words for
 * each refusal, whether the app or the server (400/413 { code }) found it.
 */
object SourceDocRules {
    /** The file itself; the server refuses larger ones with 413 source_too_large. */
    const val MAX_BYTES = 10L * 1024 * 1024
    val KINDS = setOf("pdf", "pptx", "docx", "txt", "md", "csv")

    /** What the system picker offers. .md and .csv files often carry a generic type, so the name decides in the end ([check]). */
    val PICKER_TYPES = arrayOf(
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "text/*",
        "application/octet-stream"
    )

    enum class Problem { TYPE, TOO_LARGE, UNREADABLE, EMPTY }

    /** The kind by the file name's extension (as the server reads it), or null when it is not one the build takes. */
    fun kindOf(name: String?): String? {
        val ext = name?.trim()?.lowercase()?.substringAfterLast('.', "")?.takeIf { it.isNotEmpty() } ?: return null
        return ext.takeIf { it in KINDS }
    }

    /** Checks a picked file before it is read. [size] null = not known yet (checked again while reading). */
    fun check(name: String?, size: Long?): Problem? = when {
        kindOf(name) == null -> Problem.TYPE
        size != null && size > MAX_BYTES -> Problem.TOO_LARGE
        size != null && size == 0L -> Problem.EMPTY
        else -> null
    }

    /** A server refusal code, or null when [code] is not one of the document codes. source_missing reads as unreadable. */
    fun problemForCode(code: String?): Problem? = when (code) {
        "source_type" -> Problem.TYPE
        "source_too_large" -> Problem.TOO_LARGE
        "source_unreadable", "source_missing" -> Problem.UNREADABLE
        "source_empty" -> Problem.EMPTY
        else -> null
    }

    @StringRes
    fun message(p: Problem): Int = when (p) {
        Problem.TYPE -> R.string.source_doc_err_type
        Problem.TOO_LARGE -> R.string.source_doc_err_too_large
        Problem.UNREADABLE -> R.string.source_doc_err_unreadable
        Problem.EMPTY -> R.string.source_doc_err_empty
    }
}
