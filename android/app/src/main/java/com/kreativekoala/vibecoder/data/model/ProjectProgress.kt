package com.kreativekoala.vibecoder.data.model

import com.google.gson.JsonElement

/** One entry in the server-side build log (GET api/projects/{id}/progress). */
data class ProgressEvent(
    val ts: String? = null,
    val phase: String? = null,
    val message: String? = null
)

/**
 * Response of GET api/projects/{id}/progress. Every field is defaulted so a
 * partially-populated payload from the backend never crashes the client.
 * status: "building" | "ready" | "failed" | "question" (the build came back with a question, see [BuildQuestion]) | "reply" (a
 * greeting or a question was answered in words in [reply]; nothing was built and there is no project).
 */
data class ProjectProgress(
    val success: Boolean = true,
    val status: String = "building",
    /** The real stage (queued, generating, checking, repairing, working, done, failed; [com.kreativekoala.vibecoder.util.BuildStages]). Absent from older servers. */
    val stage: String? = null,
    /** A repair has happened in this build. */
    val repaired: Boolean = false,
    /** This app's own line for [stage] while the build is in it, in the language of the request. Absent from older servers. */
    val stageText: String? = null,
    val phase: String = "",
    val detail: String = "",
    val percent: Double = 0.0,
    val startedAt: String? = null,
    val events: List<ProgressEvent>? = null,
    val error: String? = null,
    /** With "failed": the build server could not take the build (busy or down). */
    val systemBusy: Boolean = false,
    val question: BuildQuestion? = null,
    val reply: String? = null,
    /** With "ready": what the builder said about the build. Absent from older servers and after the server's hour has passed. */
    val notes: BuildNotes? = null,
    /** With "ready", only when the app said it can show them ([BUILD_CAPABILITIES]) and the server switch is on: raw JSON, read with [NextStepsParser]. */
    val nextSteps: JsonElement? = null,
    /** One plain line that repeats [notes]; never shown. */
    val summary: String? = null,
    /** With "ready", only when the app said it can show them and the server switch is on: raw JSON, read with [OpenQuestionsParser]. */
    val openQuestions: JsonElement? = null,
    /** With "ready" after a new build, only when asked for ([BUILD_CAPABILITIES]) and the server switch is on: raw JSON, read with [SelfTestParser]. */
    val selfTest: JsonElement? = null
)

/**
 * What the builder says after a build or a change, in the language of the request: what changed, what nobody checked, and a next
 * step. [unchanged] is true when a change left every file as it was (then there is no [changed]).
 */
data class BuildNotes(
    val changed: String? = null,
    val unchecked: String? = null,
    val next: String? = null,
    val unchanged: Boolean = false
) {
    val hasContent: Boolean get() = unchanged || listOf(changed, unchecked, next).any { !it.isNullOrBlank() }
}

/** What a change came back with: an answer in words (nothing changed), or the builder's notes about the change. */
data class TweakOutcome(val reply: String? = null, val notes: BuildNotes? = null, val nextSteps: List<NextStepItem> = emptyList()) {
    /** Names this outcome for the "suggestions shown" count, so every screen that shows it counts it once. Not part of equality. */
    val id: Long = nextId.incrementAndGet()

    private companion object {
        val nextId = java.util.concurrent.atomic.AtomicLong()
    }
}

/** "Ask, then build": one thing the person can choose, and honestly what it will produce. */
data class AskOption(
    val label: String = "",
    val result: String? = null
)

data class BuildQuestion(
    val question: String = "",
    val options: List<AskOption>? = null,
    /** Which question of this project it is; sent back with the answer so an old screen cannot answer a newer question. */
    val round: Int = 1
) {
    /** The options that can be shown, in the server's order (an index into this list is the answer). */
    fun choices(): List<AskOption> = options.orEmpty()
    val isUsable: Boolean get() = question.isNotBlank() && choices().size >= 2 && choices().all { it.label.isNotBlank() }
}

// What this app can show besides an app. The API only sends each of these to a client that says so:
// "ask" a question instead of an app, "notes" the builder's notes, "answer" a reply in words instead of a build, "nextSteps" up to three suggested next changes,
// "openQuestions" questions answered after the build (the app is built at once with the recommended default, see [OpenQuestion]),
// "selfTest" the list of what the build server tried on a new app ([SelfTestParser]).
/** A new build. */
val BUILD_CAPABILITIES = listOf("ask", "notes", "answer", "nextSteps", "openQuestions", "selfTest")
/** Answering a question: it may ask again, and the build that follows has notes. */
val ANSWER_CAPABILITIES = listOf("ask", "notes", "nextSteps", "selfTest")
/** A change to an app that exists. */
val TWEAK_CAPABILITIES = listOf("notes", "answer", "nextSteps")

/** Body of POST api/projects/{id}/answer: exactly one of [option] (index) and [text]. */
data class AnswerRequest(
    val userId: String,
    val option: Int? = null,
    val text: String? = null,
    val round: Int,
    val referenceImage: String? = null,
    val capabilities: List<String> = ANSWER_CAPABILITIES
)

/** [outputType] "slides" asks for a slide outline (the slide titles come back as features); null (left out) = an app plan. */
data class PlanRequest(val prompt: String, val outputType: String? = null)

data class BuildPlan(
    val summary: String = "",
    val features: List<String>? = null,
    val style: String = ""
)

/** Response of optional POST api/projects/plan. */
data class PlanResponse(
    val success: Boolean = false,
    val plan: BuildPlan? = null
)
