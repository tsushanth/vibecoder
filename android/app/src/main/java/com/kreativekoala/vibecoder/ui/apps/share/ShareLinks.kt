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

    private const val SOURCE_PARAM = "vb_src"
    const val SRC_SHARE = "share"
    const val SRC_QR = "qr"
    const val SRC_WHATSAPP = "whatsapp"
    const val SRC_TELEGRAM = "telegram"
    const val SRC_COPY = "copy"
    /** The deploy server's VISIT_SOURCES (deploy-server/visits.js): a counted visit through such a link is counted per source. */
    val SOURCES = setOf(SRC_SHARE, SRC_QR, SRC_WHATSAPP, SRC_TELEGRAM, SRC_COPY)

    /**
     * The shareable address with ?vb_src=[source] (replacing any earlier one), so visits can be counted per share channel. The
     * published page takes the parameter off the address bar when it opens. Null when the address is not shareable; the address
     * unchanged for a source off the list.
     */
    fun withSource(url: String?, source: String): String? {
        val base = shareable(url) ?: return null
        if (source !in SOURCES) return base
        val u = URI(base)
        val kept = u.rawQuery?.split('&')?.filter { it.isNotEmpty() && it.substringBefore('=') != SOURCE_PARAM }.orEmpty()
        val query = (kept + "$SOURCE_PARAM=$source").joinToString("&")
        val path = u.rawPath.orEmpty().ifEmpty { "/" }
        return "https://${u.rawAuthority}$path?$query"
    }

    /** [withSource], or [url] as it is when it cannot be made shareable (the share still goes out, just not counted per source). */
    fun tagged(url: String, source: String): String = withSource(url, source) ?: url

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
