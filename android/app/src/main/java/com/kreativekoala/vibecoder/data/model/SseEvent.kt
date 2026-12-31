package com.kreativekoala.vibecoder.data.model

import com.google.gson.JsonElement
import com.google.gson.annotations.SerializedName

sealed class SseEvent {
    data class Queued(
        @SerializedName("projectId") val projectId: String
    ) : SseEvent()

    data class Status(
        /** The real stage from a server that reports it ([com.kreativekoala.vibecoder.util.BuildStages]). */
        val stage: String? = null,
        /** This app's own line for [stage], in the language of the request (servers with PROGRESS_TEXT_ENABLED; absent otherwise). */
        val stageText: String? = null,
        val phase: String = "",
        val message: String = "",
        val detail: String = "",
        @SerializedName("progress_percent") val progressPercent: Double = 0.0,
        @SerializedName("progressPercent") val progressPercentAlt: Double? = null,
        @SerializedName("progress_end_pct") val progressEndPct: Double? = null,
        @SerializedName("progressEndPct") val progressEndPctAlt: Double? = null,
        @SerializedName("phase_duration_seconds") val phaseDurationSeconds: Double? = null,
        @SerializedName("phaseDurationSeconds") val phaseDurationSecondsAlt: Double? = null,
        @SerializedName("estimated_seconds_remaining") val estimatedSecondsRemaining: Double? = null,
        @SerializedName("estimatedSecondsRemaining") val estimatedSecondsRemainingAlt: Double? = null
    ) : SseEvent() {
        fun resolvedProgress(): Double = progressPercentAlt ?: progressPercent
        fun resolvedEta(): Double? = estimatedSecondsRemainingAlt ?: estimatedSecondsRemaining
    }

    data class Result(
        val success: Boolean = true,
        val bundle: String = "",
        @SerializedName("projectId") val projectId: String? = null,
        @SerializedName("previewUrl") val previewUrl: String? = null,
        @SerializedName("bundle_size") val bundleSize: Int? = null,
        @SerializedName("bundleSize") val bundleSizeAlt: Int? = null,
        val files: List<ProjectFile>? = null,
        @SerializedName("generation_time") val generationTime: String? = null,
        @SerializedName("generationTime") val generationTimeAlt: String? = null,
        /** What the builder said about this build or change. Absent from older servers. */
        val notes: BuildNotes? = null,
        /** Up to three suggested next changes (raw JSON, read with [NextStepsParser]). Absent unless asked for and switched on. */
        val nextSteps: JsonElement? = null,
        /** One plain line that repeats [notes]; never shown. */
        val summary: String? = null,
        /** Open questions, after a build or after an answer to one (raw JSON, read with [OpenQuestionsParser]). */
        val openQuestions: JsonElement? = null,
        /** What the build server tried on a new app (raw JSON, read with [SelfTestParser]). Absent unless asked for and switched on. */
        val selfTest: JsonElement? = null
    ) : SseEvent()

    /** A question about the app was answered in words: nothing was built or changed. */
    data class Reply(val reply: String) : SseEvent()

    data class Error(
        val error: String,
        @SerializedName("systemBusy") val systemBusy: Boolean = false,
        /** The connection broke, so what the server did is not known (set by the app, never by the server). */
        val connectionLost: Boolean = false,
        /** The HTTP status when the request itself was refused before any stream (set by the app, never by the server). */
        @Transient val httpStatus: Int? = null
    ) : SseEvent() {
        /** A change sent to an app the server no longer has (deleted elsewhere): 404 before the stream started. */
        val projectGone: Boolean get() = httpStatus == 404
        /** The request was refused before any stream and [error] is the bare "HTTP nnn: ..." form: the screen shows its own sentence
         *  instead (owner-approved wording 2026-12-30). Refusals come before the server starts any change, so nothing was changed. */
        val rawHttp: Boolean get() = httpStatus != null && error.startsWith("HTTP ")
    }
}
