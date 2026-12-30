package com.kreativekoala.vibecoder.data.repository

import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.R

/**
 * Dashboard from a spreadsheet: what the app checks before sending (the server's own first checks, backend/lib/dataDash.js; the
 * server also counts rows and columns and says so with a code), and the words for each refusal, whoever found it.
 */
object DashRules {
    const val OUTPUT_DASHBOARD = "dashboard"

    /** The file itself; the server refuses larger ones with 413 data_too_large. */
    const val MAX_BYTES = 5L * 1024 * 1024
    val KINDS = setOf("csv", "tsv", "txt", "xlsx")

    /** What the system picker offers. CSV files often carry a generic type, so the name decides in the end ([check]). */
    val PICKER_TYPES = arrayOf(
        "text/csv",
        "text/comma-separated-values",
        "text/tab-separated-values",
        "text/plain",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-excel",
        "application/octet-stream"
    )

    enum class Problem { MISSING, TYPE, TOO_LARGE, UNREADABLE, EMPTY, TOO_MANY_ROWS, TOO_MANY_COLUMNS, TOO_BIG, COLUMNS_CHANGED, NOT_DASHBOARD, SAVE }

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

    /** A server refusal code about the spreadsheet, or null for any other code. data_missing reads as unreadable (as on web). */
    fun problemForCode(code: String?): Problem? = when (code) {
        "data_missing", "data_unreadable" -> Problem.UNREADABLE
        "data_type" -> Problem.TYPE
        "data_too_large" -> Problem.TOO_LARGE
        "data_empty" -> Problem.EMPTY
        "data_too_many_rows" -> Problem.TOO_MANY_ROWS
        "data_too_many_columns" -> Problem.TOO_MANY_COLUMNS
        "data_too_big" -> Problem.TOO_BIG
        "columns_changed" -> Problem.COLUMNS_CHANGED
        "not_a_dashboard" -> Problem.NOT_DASHBOARD
        "save_failed" -> Problem.SAVE
        else -> null
    }

    /** How a failed "Replace data" is said: the code when it names one, a 413 as too large, anything else as "could not save". */
    fun replaceProblem(status: Int?, code: String?): Problem =
        problemForCode(code) ?: if (status == 413) Problem.TOO_LARGE else Problem.SAVE

    @StringRes
    fun message(p: Problem): Int = when (p) {
        Problem.MISSING -> R.string.dash_file_err_missing
        Problem.TYPE -> R.string.dash_file_err_type
        Problem.TOO_LARGE -> R.string.dash_file_err_too_large
        Problem.UNREADABLE -> R.string.dash_file_err_unreadable
        Problem.EMPTY -> R.string.dash_file_err_empty
        Problem.TOO_MANY_ROWS -> R.string.dash_file_err_too_many_rows
        Problem.TOO_MANY_COLUMNS -> R.string.dash_file_err_too_many_columns
        Problem.TOO_BIG -> R.string.dash_file_err_too_big
        Problem.COLUMNS_CHANGED -> R.string.dash_file_err_columns_changed
        Problem.NOT_DASHBOARD -> R.string.dash_err_not_dashboard
        Problem.SAVE -> R.string.dash_err_save
    }

    /** The build server's English failure lines for a dashboard (worker/server.js), shown in the app's language; null for any other text. */
    private val serverLines = mapOf(
        "The dashboard could not be made. Please try again." to R.string.dash_err_build,
        "Could not apply the change to the dashboard. Please try again." to R.string.dash_err_change,
        "This project is not a dashboard" to R.string.dash_err_not_dashboard
    )

    @StringRes
    fun resForServerLine(message: String?): Int? = message?.trim()?.let { serverLines[it] }
}
