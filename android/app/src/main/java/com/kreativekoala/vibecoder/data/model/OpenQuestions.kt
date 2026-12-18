package com.kreativekoala.vibecoder.data.model

import com.google.gson.JsonElement
import com.google.gson.JsonObject

/**
 * Questions that don't stop the build: the app is built at once with a recommended default for each, and the questions are shown
 * after it is ready. Keeping the default changes nothing; another answer is a follow-up change (not counted against the limit).
 * The texts come from the server already in the person's language.
 */
data class OpenOption(val id: String, val label: String, val result: String, val recommended: Boolean)

data class OpenQuestion(
    val id: String,
    /** "open", "kept", "changing" or "answered". */
    val status: String,
    val question: String,
    /** The recommended option first. */
    val options: List<OpenOption>,
    /** Hint for the person's own words, or null when only the options fit. */
    val free: String?,
    /** What the app uses now (the recommended option's label). */
    val usingNow: String
) {
    val isOpen: Boolean get() = status == STATUS_OPEN

    companion object {
        const val STATUS_OPEN = "open"
        const val STATUS_KEPT = "kept"
        const val STATUS_CHANGING = "changing"
        const val STATUS_ANSWERED = "answered"
        val STATUSES = setOf(STATUS_OPEN, STATUS_KEPT, STATUS_CHANGING, STATUS_ANSWERED)
    }
}

/** Body field `openAnswer` of POST api/projects/{id}/tweak: exactly one of [option] (an option id) and [text]. */
data class OpenAnswer(val questionId: String, val option: String? = null, val text: String? = null)

data class OpenKeepRequest(val userId: String)

/** Response of GET api/projects/{id}/open-questions and POST .../{qid}/keep: raw JSON, read with [OpenQuestionsParser]. */
data class OpenQuestionsResponse(val questions: JsonElement? = null)

/** What answering one way does: keep the default (no change) or make this change. */
sealed class OpenAnswerPlan {
    object Keep : OpenAnswerPlan()
    /** [label] is what the chat shows as the person's words. */
    data class Change(val answer: OpenAnswer, val label: String) : OpenAnswerPlan()
}

object OpenQuestionsParser {
    const val MAX = 3
    const val MAX_ANSWER_CHARS = 300

    /** The first [MAX] usable questions; anything malformed is dropped so an odd payload never breaks the result it sits in. */
    fun parse(raw: JsonElement?): List<OpenQuestion> {
        if (raw == null || !raw.isJsonArray) return emptyList()
        val out = ArrayList<OpenQuestion>(MAX)
        for (el in raw.asJsonArray) {
            if (out.size >= MAX) break
            val obj = el as? JsonObject ?: continue
            val id = text(obj, "id") ?: continue
            val question = text(obj, "question") ?: continue
            val status = text(obj, "status")?.takeIf { it in OpenQuestion.STATUSES } ?: continue
            val options = (obj.get("options")?.takeIf { it.isJsonArray }?.asJsonArray ?: continue).mapNotNull { o ->
                val oo = o as? JsonObject ?: return@mapNotNull null
                val oid = text(oo, "id") ?: return@mapNotNull null
                val label = text(oo, "label") ?: return@mapNotNull null
                val rec = oo.get("recommended")?.let { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean && it.asBoolean } ?: false
                OpenOption(oid, label, text(oo, "result").orEmpty(), rec)
            }.take(4)
            if (options.isEmpty()) continue
            val free = text(obj, "free")
            if (options.size < 2 && free == null) continue
            if (out.any { it.id == id }) continue
            out += OpenQuestion(id, status, question, options, free, text(obj, "usingNow") ?: options.firstOrNull { it.recommended }?.label.orEmpty())
        }
        return out
    }

    /** An option tap ([optionId]) or typed words ([text]); null when it cannot be used. */
    fun plan(q: OpenQuestion, optionId: String? = null, text: String? = null): OpenAnswerPlan? {
        if (optionId != null) {
            val o = q.options.firstOrNull { it.id == optionId } ?: return null
            return if (o.recommended) OpenAnswerPlan.Keep else OpenAnswerPlan.Change(OpenAnswer(q.id, option = o.id), o.label)
        }
        val words = text?.trim()?.take(MAX_ANSWER_CHARS).orEmpty()
        if (words.isEmpty() || q.free == null) return null
        return OpenAnswerPlan.Change(OpenAnswer(q.id, text = words), words)
    }

    fun withStatus(list: List<OpenQuestion>, id: String, status: String): List<OpenQuestion> = list.map { if (it.id == id) it.copy(status = status) else it }

    private fun text(obj: JsonObject, key: String): String? {
        val v = obj.get(key) ?: return null
        if (!v.isJsonPrimitive || !v.asJsonPrimitive.isString) return null
        return v.asString.trim().takeIf { it.isNotEmpty() }
    }
}
