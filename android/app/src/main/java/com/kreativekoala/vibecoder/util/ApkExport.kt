package com.kreativekoala.vibecoder.util

import android.content.Intent
import android.net.Uri
import com.kreativekoala.vibecoder.data.model.ExportApkResponse

/**
 * Android export hands over a short-lived https download link; the app opens it in the browser, which downloads the file and offers
 * to install it. The app never writes the file or calls the installer itself, so it needs no install-packages permission.
 */
object ApkExport {
    /** The link to open, or null when the answer is not a success with a plain https link. */
    fun downloadLink(response: ExportApkResponse): String? {
        if (!response.success) return null
        val url = response.downloadUrl?.trim() ?: return null
        return if (isHttps(url)) url else null
    }

    private fun isHttps(url: String): Boolean {
        if (url.length > 4000) return false
        val uri = try { java.net.URI(url) } catch (e: Exception) { return false }
        return uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrEmpty() && uri.userInfo == null
    }

    fun viewIntent(url: String): Intent =
        Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}
