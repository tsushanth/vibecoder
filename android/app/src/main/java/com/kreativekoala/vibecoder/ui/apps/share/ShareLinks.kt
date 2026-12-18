package com.kreativekoala.vibecoder.ui.apps.share

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.net.URI
import java.net.URLEncoder

/**
 * First-visitor kit helpers, plain JVM so they can be unit tested. Always the PUBLIC address: the creator's signed open link
 * (AppVisits.openUrl, parameter vb_own) leaves their own visits out of the count and must never be shared.
 */
object ShareLinks {
    private const val OWNER_PARAM = "vb_own"
    const val QUIET_ZONE = 4

    /** The address to share: https only, no owner-visit signature, no credentials, no trailing slash. Null when unsafe. */
    fun shareable(url: String?): String? {
        if (url.isNullOrBlank()) return null
        val u = runCatching { URI(url.trim()) }.getOrNull() ?: return null
        if (u.scheme != "https" || u.host.isNullOrEmpty() || u.rawUserInfo != null) return null
        val query = u.rawQuery?.split('&')?.filter { it.isNotEmpty() && it.substringBefore('=') != OWNER_PARAM }?.joinToString("&")
        val base = "https://${u.rawAuthority}${u.rawPath.orEmpty()}"
        val withQuery = if (query.isNullOrEmpty()) base else "$base?$query"
        return if (query.isNullOrEmpty()) withQuery.trimEnd('/') else withQuery
    }

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    /** WhatsApp share link: the text already holds the address. */
    fun whatsapp(text: String): String = "https://wa.me/?text=${enc(text)}"

    /** Telegram share link: Telegram shows the address and the text separately. */
    fun telegram(url: String, text: String): String = "https://t.me/share/url?url=${enc(url)}&text=${enc(text)}"

    /** QR modules of [value] (error correction M) with a 4-module quiet zone; [row][col] true = dark. */
    fun qrModules(value: String): Array<BooleanArray> {
        val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to QUIET_ZONE, EncodeHintType.CHARACTER_SET to "UTF-8")
        // width/height 0: one pixel per module, so the matrix is exactly the modules plus the quiet zone
        val m = QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, hints)
        return Array(m.height) { y -> BooleanArray(m.width) { x -> m.get(x, y) } }
    }
}
