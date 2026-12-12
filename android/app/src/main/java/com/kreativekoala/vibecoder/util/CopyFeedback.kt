package com.kreativekoala.vibecoder.util

import android.content.Context
import android.os.Build
import android.widget.Toast
import com.kreativekoala.vibecoder.R

/** A short "Copied" toast after copying a link, only where the system shows no clipboard notice of its own (Android 12 and older). */
object CopyFeedback {
    fun needsToast(sdk: Int): Boolean = sdk < 33

    fun show(context: Context) {
        if (needsToast(Build.VERSION.SDK_INT)) Toast.makeText(context, R.string.app_keys_copied, Toast.LENGTH_SHORT).show()
    }
}
