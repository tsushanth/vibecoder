package com.kreativekoala.vibecoder.util

import android.content.Context
import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.R
import java.io.IOException

/**
 * The reason shown after "Failed to delete: ", "Publish failed: " and the like. Never the exception's own text: retrofit's is
 * "HTTP 500 ", OkHttp's "Unable to resolve host ...", ours "No bundle" (owner rule 2026-12-29; RatingKit-Android badstate,
 * lint rule ExceptionMessageInUi). Offline says check the connection, an expired session says sign in, anything else is the
 * plain "Something went wrong. Try again.", in the language the person picked.
 */
object FailureText {
    @StringRes
    fun res(e: Throwable): Int {
        val status = (e as? retrofit2.HttpException)?.code()
        return when {
            status == 401 -> R.string.err_sign_in_changes
            status != null -> R.string.app_data_error_other
            e is IOException -> R.string.app_data_error_network
            else -> R.string.app_data_error_other
        }
    }

    fun reason(context: Context, e: Throwable): String = context.appString(res(e))
}
