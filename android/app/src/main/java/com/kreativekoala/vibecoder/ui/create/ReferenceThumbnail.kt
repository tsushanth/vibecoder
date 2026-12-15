package com.kreativekoala.vibecoder.ui.create

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap

/** Decodes the attached reference image as a small preview. The base64 sent to the build is untouched. */
object ReferenceThumbnail {
    /** Largest power of two that keeps the decoded height at or above [targetHeight]. */
    fun sampleSize(width: Int, height: Int, targetHeight: Int): Int {
        if (width <= 0 || height <= 0 || targetHeight <= 0) return 1
        var sample = 1
        while (height / (sample * 2) >= targetHeight) sample *= 2
        return sample
    }

    fun decode(base64: String, targetHeightPx: Int): ImageBitmap? = runCatching {
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val options = BitmapFactory.Options().apply {
            inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, targetHeightPx)
        }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
    }.getOrNull()
}
