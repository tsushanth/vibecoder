package com.kreativekoala.vibecoder.data.model

/** One entry in the server-side build log (GET api/projects/{id}/progress). */
data class ProgressEvent(
    val ts: String? = null,
    val phase: String? = null,
    val message: String? = null
)

/**
 * Response of GET api/projects/{id}/progress. Every field is defaulted so a
 * partially-populated payload from the backend never crashes the client.
 * status: "building" | "ready" | "failed" | "question" (the build came back with a question, see [BuildQuestion]).
 */
data class ProjectProgress(
    val success: Boolean = true,
    val status: String = "building",
    val phase: String = "",
    val detail: String = "",
    val percent: Double = 0.0,
    val startedAt: String? = null,
    val events: List<ProgressEvent>? = null,
    val error: String? = null,
    val question: BuildQuestion? = null
)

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

/** Tells the API this app can show a question instead of an app. */
val ASK_CAPABILITIES = listOf("ask")

/** Body of POST api/projects/{id}/answer: exactly one of [option] (index) and [text]. */
data class AnswerRequest(
    val userId: String,
    val option: Int? = null,
    val text: String? = null,
    val round: Int,
    val referenceImage: String? = null,
    val capabilities: List<String> = ASK_CAPABILITIES
)

data class PlanRequest(val prompt: String)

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
