package com.kreativekoala.vibecoder.data.model

import com.google.gson.JsonElement
import com.google.gson.JsonObject

/** One suggested next change from the server: [id] is from a closed list, [label] and [prompt] are English (the fallback when the app has no text for the id). */
data class NextStepItem(val id: String, val label: String, val prompt: String)

/**
 * Reads the `nextSteps` field of a build or change result. The field is kept as raw JSON by the models so that an odd shape (not an
 * array, an item that is a string, a number where text should be) can never fail the parse of the result it sits in.
 */
object NextStepsParser {
    /** At most this many suggestions are ever shown. */
    const val MAX = 3

    /** The first [MAX] well-formed items in the server's order. An item needs a non-blank `id`, `label` and `prompt` (all JSON strings); the rest are dropped. */
    fun parse(raw: JsonElement?): List<NextStepItem> {
        if (raw == null || !raw.isJsonArray) return emptyList()
        val out = ArrayList<NextStepItem>(MAX)
        for (el in raw.asJsonArray) {
            if (out.size >= MAX) break
            val obj = el as? JsonObject ?: continue
            val id = text(obj, "id") ?: continue
            val label = text(obj, "label") ?: continue
            val prompt = text(obj, "prompt") ?: continue
            if (out.any { it.id == id }) continue
            out += NextStepItem(id, label, prompt)
        }
        return out
    }

    private fun text(obj: JsonObject, key: String): String? {
        val v = obj.get(key) ?: return null
        if (!v.isJsonPrimitive || !v.asJsonPrimitive.isString) return null
        return v.asString.trim().takeIf { it.isNotEmpty() }
    }
}
