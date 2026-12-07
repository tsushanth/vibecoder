package com.kreativekoala.vibecoder.util

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream

/** Shrinks a picked reference image before it is kept in UI state and sent with a build. */
object ReferenceImage {
    const val MAX_SIDE = 1280
    private const val JPEG_QUALITY = 85

    /** Smallest power-of-two sample size that brings the longest side down to at most [maxSide]. */
    fun sampleSize(width: Int, height: Int, maxSide: Int = MAX_SIDE): Int {
        val longest = maxOf(width, height)
        var sample = 1
        // Ceiling division: the decoder can round an odd size up.
        while ((longest + sample - 1) / sample > maxSide) sample *= 2
        return sample
    }

    /** Returns the image as base64 JPEG with its longest side at most [MAX_SIDE], or null if it can't be read. */
    fun loadAsBase64(context: Context, uri: Uri): String? = try {
        val resolver = context.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            null
        } else {
            val opts = BitmapFactory.Options().apply { inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight) }
            val decoded = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
            decoded?.let { bmp ->
                // Re-encoding drops EXIF, so apply the camera's rotation to the pixels.
                val degrees = runCatching {
                    resolver.openInputStream(uri)?.use {
                        ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
                    }
                }.getOrNull().let {
                    when (it) {
                        ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                        ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                        ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                        else -> 0f
                    }
                }
                val upright = if (degrees == 0f) bmp
                    else Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, Matrix().apply { postRotate(degrees) }, true)
                val out = ByteArrayOutputStream()
                upright.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
                if (upright !== bmp) upright.recycle()
                bmp.recycle()
                Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            }
        }
    } catch (_: Exception) {
        null
    } catch (_: OutOfMemoryError) {
        null
    }
}
