package com.kreativekoala.vibecoder.ui.preview

import com.google.gson.Gson
import com.kreativekoala.vibecoder.data.model.QuickEditElement
import com.kreativekoala.vibecoder.data.model.QuickEditRequest
import com.kreativekoala.vibecoder.data.model.QuickEditResponse
import com.kreativekoala.vibecoder.data.model.QuickEditSet
import kotlinx.coroutines.CancellationException
import retrofit2.HttpException
import kotlin.math.roundToInt

/** What a quick edit came back with. */
sealed class QuickEditResult {
    /** Written (or [unchanged]: already so, nothing committed). [bundle] is the app's new files (base64 zip) when written. */
    data class Saved(val unchanged: Boolean, val bundle: String?, val previewUrl: String?, val commitSha: String?) : QuickEditResult()
    /** 409 not_editable: the element is made by the app's code; offer the same edit as an AI change. */
    object NotEditable : QuickEditResult()
    /** save_failed, busy, a 404 while the server's switch is off, no network: show the error and keep the panel. */
    data class Failed(val code: String?) : QuickEditResult()
}

/**
 * Quick edit (server PR #711): text, text colour, background and text size of the picked element saved straight into the app's HTML,
 * with no AI and no change counted. Shown only while GET api/projects/modes says quickEdit; otherwise the panel is visual edit v1.
 */
object QuickEdit {
    const val MIN_SIZE = 8
    const val MAX_SIZE = 96
    const val SIZE_STEP = 2
    private const val MAX_TEXT = 300
    private val HEX = Regex("^#[0-9a-fA-F]{6}$")
    private val gson = Gson()

    fun request(tag: String, currentText: String, set: QuickEditSet): QuickEditRequest =
        QuickEditRequest(QuickEditElement(tag, currentText.take(MAX_TEXT)), clean(set))

    /** Keeps only values the server accepts: plain text, "#rrggbb" in lower case and a size within 8-96. */
    fun clean(set: QuickEditSet) = QuickEditSet(
        text = set.text?.replace(Regex("\\s+"), " ")?.trim()?.take(MAX_TEXT)?.takeIf { it.isNotEmpty() },
        color = set.color?.takeIf { HEX.matches(it) }?.lowercase(),
        background = set.background?.takeIf { HEX.matches(it) }?.lowercase(),
        fontSize = set.fontSize?.coerceIn(MIN_SIZE, MAX_SIZE)
    )

    /** The computed font size the picker logged ("16px", "15.5px") as whole px within 8-96, or null when there is none. */
    fun parseSize(size: String?): Int? {
        val m = Regex("^\\s*(\\d+(?:\\.\\d+)?)px\\s*$").find(size ?: return null) ?: return null
        val v = m.groupValues[1].toDoubleOrNull() ?: return null
        if (v <= 0.0) return null
        return v.roundToInt().coerceIn(MIN_SIZE, MAX_SIZE)
    }

    /** One step of the A- / A+ buttons: 2 at a time, kept within 8-96. */
    fun step(current: Int, larger: Boolean): Int = (current + if (larger) SIZE_STEP else -SIZE_STEP).coerceIn(MIN_SIZE, MAX_SIZE)

    /** A computed CSS colour ("rgb(17, 17, 17)", "rgba(0, 0, 0, 1)", "#abc123") as "#rrggbb"; null for a see-through or unknown one. */
    fun cssToHex(css: String?): String? {
        val s = css?.trim()?.lowercase() ?: return null
        if (HEX.matches(s)) return s
        val m = Regex("^rgba?\\(\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*(?:,\\s*([0-9.]+)\\s*)?\\)$").find(s) ?: return null
        val alpha = m.groupValues[4].takeIf { it.isNotEmpty() }?.toDoubleOrNull()
        if (alpha != null && alpha < 1.0) return null
        val (r, g, b) = (1..3).map { m.groupValues[it].toInt() }
        if (r > 255 || g > 255 || b > 255) return null
        return "#%02x%02x%02x".format(r, g, b)
    }

    /**
     * One quick edit through [call]; every outcome is mapped, nothing is thrown but cancellation. The outcome and wait go to
     * SessionTrail ("quick_edit": ok / not_editable / failed with the server's code) for the "Enjoying VibeBuild?" answer.
     */
    suspend fun send(call: suspend () -> QuickEditResponse): QuickEditResult {
        val startedAt = System.currentTimeMillis()
        var thrown: String? = null
        val r = try {
            map(call())
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpException) {
            mapError(e.code(), runCatching { e.response()?.errorBody()?.string() }.getOrNull())
        } catch (e: Exception) {
            thrown = com.kreativekoala.vibecoder.util.Trail.code(e)
            QuickEditResult.Failed(null)
        }
        trail(r, System.currentTimeMillis() - startedAt, thrown)
        return r
    }

    private fun trail(r: QuickEditResult, waitedMs: Long, thrown: String?) {
        try {
            when (r) {
                is QuickEditResult.Saved -> com.kreativekoala.vibecoder.util.Trail.quickEdit("ok", waitedMs)
                QuickEditResult.NotEditable -> com.kreativekoala.vibecoder.util.Trail.quickEdit(NOT_EDITABLE, waitedMs)
                is QuickEditResult.Failed -> com.kreativekoala.vibecoder.util.Trail.quickEdit("failed", waitedMs, r.code ?: thrown ?: "quick_edit_failed")
            }
        } catch (_: Throwable) {
        }
    }

    fun map(r: QuickEditResponse?): QuickEditResult = when {
        r?.success != true -> if (r?.code == NOT_EDITABLE) QuickEditResult.NotEditable else QuickEditResult.Failed(r?.code)
        r.unchanged == true -> QuickEditResult.Saved(unchanged = true, bundle = null, previewUrl = r.previewUrl, commitSha = null)
        else -> QuickEditResult.Saved(unchanged = false, bundle = r.bundle?.takeIf { it.isNotBlank() }, previewUrl = r.previewUrl, commitSha = r.commitSha)
    }

    fun mapError(status: Int, body: String?): QuickEditResult {
        val code = runCatching { gson.fromJson(body, QuickEditResponse::class.java)?.code }.getOrNull()
        return if (status == 409 && (code == null || code == NOT_EDITABLE)) QuickEditResult.NotEditable else QuickEditResult.Failed(code)
    }

    /** The same edit as an AI change (the "Send as a change" button): visual edit v1's words for the element. */
    fun fallbackWords(el: PickedElement, currentText: String, set: QuickEditSet): String {
        val e = el.copy(text = currentText)
        return when {
            set.text != null -> VisualEdit.textChange(e, set.text)
            set.color != null -> VisualEdit.colourChange(e, background = false, hex = set.color)
            set.background != null -> VisualEdit.colourChange(e, background = true, hex = set.background)
            set.fontSize != null -> VisualEdit.scopedChange("Make the text size of this element ${set.fontSize}px.", e)
            else -> VisualEdit.scopedChange("", e)
        }
    }

    const val NOT_EDITABLE = "not_editable"
}

/**
 * What the quick-edit panel remembers about the element as it is on the page now: its text (how the server finds it), colours as
 * "#rrggbb" (null when see-through or unknown) and size. Undo sends [inverse] of the last saved edit.
 */
data class QuickEditPanelState(val text: String, val color: String?, val background: String?, val size: Int?) {
    fun after(set: QuickEditSet) = QuickEditPanelState(
        text = set.text ?: text, color = set.color ?: color, background = set.background ?: background, size = set.fontSize ?: size
    )

    /** The edit that puts back what [set] changed, or null when the earlier value cannot be written (a see-through background). */
    fun inverse(set: QuickEditSet): QuickEditSet? {
        val out = QuickEditSet(
            text = set.text?.let { text },
            color = set.color?.let { color ?: return null },
            background = set.background?.let { background ?: return null },
            fontSize = set.fontSize?.let { size ?: return null }
        )
        return out.takeIf { it.text != null || it.color != null || it.background != null || it.fontSize != null }
    }

    companion object {
        fun from(el: PickedElement) = QuickEditPanelState(el.text, QuickEdit.cssToHex(el.color), QuickEdit.cssToHex(el.bg), QuickEdit.parseSize(el.size))
    }
}
