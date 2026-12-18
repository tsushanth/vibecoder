package com.kreativekoala.vibecoder.data.model

import com.google.gson.JsonElement
import com.google.gson.JsonObject

/** One line of the self-test list: [text] is a sentence from the server in the language of the request. */
data class SelfTestLine(val status: String, val text: String)

/**
 * What the build server tried on a new app (at phone size; two visitors for a shared app; the main action and one more), what did not
 * work after its one repair attempt, and what it could not try. Only the sentences come from the server; the headings are the app's.
 * [machine]: the sentences were machine-translated.
 */
data class SelfTestList(
    val tested: List<SelfTestLine> = emptyList(),
    val failed: List<SelfTestLine> = emptyList(),
    val untested: List<String> = emptyList(),
    val machine: Boolean = false
) {
    val hasContent: Boolean get() = tested.isNotEmpty() || failed.isNotEmpty() || untested.isNotEmpty()
}

/**
 * Reads the `selfTest` field of a build result or of the progress answer. Kept as raw JSON by the models, like `nextSteps`, so an odd
 * shape can never fail the parse of the result it sits in. Unknown statuses and blank sentences are dropped.
 */
object SelfTestParser {
    const val MAX_LINES = 12
    private val TESTED = setOf("passed", "repaired")
    private val FAILED = setOf("failed", "not_repaired")

    fun parse(raw: JsonElement?): SelfTestList? {
        val obj = raw as? JsonObject ?: return null
        val untested = obj.get("untested")?.takeIf { it.isJsonArray }?.asJsonArray?.mapNotNull { text(it) }?.take(MAX_LINES) ?: emptyList()
        val machine = obj.get("machine")?.let { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean && it.asBoolean } ?: false
        return SelfTestList(lines(obj, "tested", TESTED), lines(obj, "failed", FAILED), untested, machine).takeIf { it.hasContent }
    }

    private fun lines(obj: JsonObject, key: String, allowed: Set<String>): List<SelfTestLine> {
        val arr = obj.get(key)?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val status = text(o.get("status")) ?: return@mapNotNull null
            val words = text(o.get("text")) ?: return@mapNotNull null
            if (status in allowed) SelfTestLine(status, words) else null
        }.take(MAX_LINES)
    }

    private fun text(v: JsonElement?): String? {
        if (v == null || !v.isJsonPrimitive || !v.asJsonPrimitive.isString) return null
        return v.asString.trim().takeIf { it.isNotEmpty() }
    }
}
