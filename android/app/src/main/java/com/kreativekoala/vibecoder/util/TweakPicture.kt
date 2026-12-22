package com.kreativekoala.vibecoder.util

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * A picture for the next typed change (parity item 6): a screenshot of the app or an example of what the maker wants. Chosen in the
 * preview's change box, taken (once) by ProjectRepository.tweak when that change is sent, and never stored on the phone or the server.
 * The builder reads PNG, JPEG, WebP and GIF up to 15 MB.
 */
object TweakPicture {
    const val MAX_BYTES = 15 * 1024 * 1024

    enum class Problem { TYPE, SIZE }

    private val _pending = MutableStateFlow<String?>(null)
    /** Base64 (no data: prefix) of the chosen picture, or null. */
    val pending: StateFlow<String?> = _pending

    /** null when the bytes are a picture the builder reads, else why not. */
    fun problem(bytes: ByteArray): Problem? {
        if (bytes.size > MAX_BYTES) return Problem.SIZE
        return if (isPicture(bytes)) null else Problem.TYPE
    }

    fun isPicture(b: ByteArray): Boolean {
        fun at(i: Int) = b[i].toInt() and 0xff
        if (b.size >= 8 && at(0) == 0x89 && at(1) == 0x50 && at(2) == 0x4e && at(3) == 0x47) return true // PNG
        if (b.size >= 3 && at(0) == 0xff && at(1) == 0xd8 && at(2) == 0xff) return true // JPEG
        if (b.size >= 12 && String(b, 0, 4, Charsets.ISO_8859_1) == "RIFF" && String(b, 8, 4, Charsets.ISO_8859_1) == "WEBP") return true
        if (b.size >= 6 && String(b, 0, 6, Charsets.ISO_8859_1).let { it == "GIF87a" || it == "GIF89a" }) return true
        return false
    }

    fun set(base64: String?) { _pending.value = base64?.takeIf { it.isNotEmpty() } }
    fun clear() { _pending.value = null }

    /** The picture for the change being sent now, cleared so it goes with that change only. */
    fun take(): String? { val p = _pending.value; _pending.value = null; return p }
}
