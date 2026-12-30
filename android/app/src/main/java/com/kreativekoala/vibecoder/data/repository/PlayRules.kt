package com.kreativekoala.vibecoder.data.repository

import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.AabExportRequest
import com.kreativekoala.vibecoder.data.model.AabKey

/**
 * Download for Google Play: the same package-name and key-file rules the API checks (backend/lib/aabExport.js, web lib/playExport.ts),
 * the request body, and the words for each refusal.
 */
object PlayRules {
    /** A keystore is a few KB; the server takes at most this much. */
    const val MAX_KEY_BYTES = 64L * 1024
    const val DEFAULT_ALIAS = "upload"

    /** What the system picker offers for the upload key; keystores rarely carry a useful type, so the name decides ([keyFileProblem]). */
    val KEY_PICKER_TYPES = arrayOf("application/x-java-keystore", "application/x-pkcs12", "application/octet-stream", "*/*")

    enum class Problem {
        PACKAGE_FORMAT, PACKAGE_RESERVED, PACKAGE_EXAMPLE, PACKAGE_LOCKED,
        KEY_INVALID, KEY_TYPE, KEY_SIZE, KEY_MISSING, PASSWORD_MISSING,
        NO_HOST, BUSY, FAILED
    }

    private val JAVA_RESERVED = ("abstract assert boolean break byte case catch char class const continue default do double else enum extends final " +
        "finally float for goto if implements import instanceof int interface long native new package private protected public return short static " +
        "strictfp super switch synchronized this throw throws transient try void volatile while true false null _ var record yield sealed permits")
        .split(' ').toSet()
    private val SEGMENT = Regex("^[a-z][a-z0-9_]*$")

    /** [defaultPackage] is this project's own com.vibebuild.app.… name, the one com.vibebuild name allowed. */
    fun packageProblem(name: String, defaultPackage: String?): Problem? {
        if (name.isEmpty() || name.length > 100) return Problem.PACKAGE_FORMAT
        val parts = name.split('.')
        if (parts.size < 2) return Problem.PACKAGE_FORMAT
        if (parts.any { !SEGMENT.matches(it) || it in JAVA_RESERVED }) return Problem.PACKAGE_FORMAT
        if ((name == "com.vibebuild" || name.startsWith("com.vibebuild.")) && name != defaultPackage) return Problem.PACKAGE_RESERVED
        if (name == "com.example" || name.startsWith("com.example.")) return Problem.PACKAGE_EXAMPLE
        return null
    }

    /** A keystore file: one of the usual extensions, not empty, at most 64 KB. [size] null = not known yet (checked while reading). */
    fun keyFileProblem(name: String?, size: Long?): Problem? = when {
        name == null || !Regex("\\.(jks|keystore|p12|pfx)$", RegexOption.IGNORE_CASE).containsMatchIn(name.trim()) -> Problem.KEY_TYPE
        size != null && (size <= 0 || size > MAX_KEY_BYTES) -> Problem.KEY_SIZE
        else -> null
    }

    /** A server code (or one of ours); unknown codes read as the general failure. */
    fun problemForCode(code: String?): Problem = when (code) {
        "package_format" -> Problem.PACKAGE_FORMAT
        "package_reserved" -> Problem.PACKAGE_RESERVED
        "package_example" -> Problem.PACKAGE_EXAMPLE
        "package_locked" -> Problem.PACKAGE_LOCKED
        "key_invalid" -> Problem.KEY_INVALID
        "key_type" -> Problem.KEY_TYPE
        "key_size" -> Problem.KEY_SIZE
        "key_missing" -> Problem.KEY_MISSING
        "password_missing" -> Problem.PASSWORD_MISSING
        "no_host" -> Problem.NO_HOST
        "busy", "rate_limited" -> Problem.BUSY
        else -> Problem.FAILED
    }

    /** The request: the package name only while it can still be chosen, the key only for an update (alias blank = "upload"). */
    fun body(packageName: String, locked: Boolean, key: AabKey?): AabExportRequest = AabExportRequest(
        packageName = if (locked) null else packageName.trim(),
        key = key?.let { AabKey(jks = it.jks, password = it.password, alias = it.alias.trim().ifEmpty { DEFAULT_ALIAS }) }
    )

    /** A file name for the save dialog that cannot carry a path or odd characters. */
    fun safeFileName(name: String?): String =
        name?.takeIf { Regex("^[A-Za-z0-9._-]{1,120}$").matches(it) && !it.startsWith(".") } ?: "app-google-play.zip"

    @StringRes
    fun message(p: Problem): Int = when (p) {
        Problem.PACKAGE_FORMAT -> R.string.play_err_package_format
        Problem.PACKAGE_RESERVED -> R.string.play_err_package_reserved
        Problem.PACKAGE_EXAMPLE -> R.string.play_err_package_example
        Problem.PACKAGE_LOCKED -> R.string.play_err_package_locked
        Problem.KEY_INVALID -> R.string.play_err_key_invalid
        Problem.KEY_TYPE -> R.string.play_err_key_type
        Problem.KEY_SIZE -> R.string.play_err_key_size
        Problem.KEY_MISSING -> R.string.play_err_key_missing
        Problem.PASSWORD_MISSING -> R.string.play_err_password_missing
        Problem.NO_HOST -> R.string.play_err_no_host
        Problem.BUSY -> R.string.play_err_busy
        Problem.FAILED -> R.string.play_err_failed
    }
}
