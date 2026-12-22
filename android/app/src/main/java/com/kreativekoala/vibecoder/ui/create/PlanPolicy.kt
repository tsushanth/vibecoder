package com.kreativekoala.vibecoder.ui.create

import com.kreativekoala.vibecoder.data.model.BuildPlan

/**
 * When a build needs the "here is the plan, press Build" step first. A short, clear prompt goes straight to the build (the plan
 * step is one more model call and one more tap); a long prompt, or one with a reference image, still shows the plan.
 * Same rule and same limit as the web app (web/src/lib/planPolicy.ts).
 */
object PlanPolicy {
    const val SHORT_PROMPT_MAX_CHARS = 160

    fun shouldAskForPlan(prompt: String, hasReferenceImage: Boolean): Boolean {
        if (hasReferenceImage) return true
        return prompt.trim().length > SHORT_PROMPT_MAX_CHARS
    }

    // Limits of an edited outline, the same as the server's (backend/lib/editedPlan.js) and the web app's (lib/planEdit.ts).
    const val MAX_SUMMARY = 400
    const val MAX_FEATURE = 120
    const val MAX_FEATURES = 8
    const val MAX_STYLE = 200
    private const val MAX_CHANGE = 2000
    /** Longest plan step, shown in full; the same as the server's (backend/lib/changePlan.js) and the web app's. */
    const val MAX_STEP = 400
    /** Read by the builder inside the change words; not shown to the person. Same text as the web app. */
    const val STEPS_HEADING = "Steps the maker approved for this change:"

    private fun one(s: String?, max: Int) = (s ?: "").replace(Regex("\\s+"), " ").trim().take(max)

    /** The outline as it will be sent: trimmed, capped, empty items dropped; null when nothing is left. */
    fun cleanEdited(p: BuildPlan): BuildPlan? {
        val summary = one(p.summary, MAX_SUMMARY)
        val features = p.features.orEmpty().map { one(it, MAX_FEATURE) }.filter { it.isNotEmpty() }.take(MAX_FEATURES)
        if (summary.isEmpty() && features.isEmpty()) return null
        return BuildPlan(summary = summary, features = features, style = one(p.style, MAX_STYLE))
    }

    fun samePlan(a: BuildPlan?, b: BuildPlan?): Boolean =
        a != null && b != null && a.summary == b.summary && a.style == b.style && a.features.orEmpty() == b.features.orEmpty()

    /** A change this long gets its plan shown first (same threshold as a new build's plan). */
    fun shouldPlanChange(words: String): Boolean = words.trim().length > SHORT_PROMPT_MAX_CHARS

    /** The change words with the approved steps appended, never over the server's limit (steps that do not fit are left out). */
    fun changeWithPlan(words: String, steps: List<String>): String {
        val base = words.trim().take(MAX_CHANGE)
        val clean = steps.map { one(it, MAX_STEP) }.filter { it.isNotEmpty() }
        if (clean.isEmpty()) return base
        val head = "$base\n\n$STEPS_HEADING"
        if (head.length >= MAX_CHANGE) return base
        val out = StringBuilder(head)
        for (s in clean) {
            val line = "\n- $s"
            if (out.length + line.length > MAX_CHANGE) break
            out.append(line)
        }
        return if (out.length == head.length) base else out.toString()
    }
}
