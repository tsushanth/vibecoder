package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.BuildPlan

/** One try of the optional plan step (POST api/projects/plan). */
sealed class PlanAttempt {
    data class Ready(val plan: BuildPlan) : PlanAttempt()
    /** The server could not make a plan right now and says one more try after [delayMs] may work. */
    data class RetryAfter(val delayMs: Long) : PlanAttempt()
    /** No plan (any other failure, a refusal, no idea in the words, a timeout): build straight away. */
    object Failed : PlanAttempt()
}

/**
 * The plan step's one retry (server contract, vibecoder-api v192): only a 503 with code plan_unavailable and a Retry-After of at most
 * [MAX_RETRY_AFTER_S] seconds is tried once more, after that wait. 422 plan_no_idea, 503 plan_not_configured (no Retry-After) and the
 * cost-guard 503s (paused: Retry-After 600, budget_unavailable: 120) are not retried: the build goes ahead without a plan.
 */
object PlanRetry {
    const val CODE_UNAVAILABLE = "plan_unavailable"
    const val MAX_RETRY_AFTER_S = 10
    /** Each try has its own window, so the wait and the second call are never cut off by the first try's timeout. */
    const val ATTEMPT_TIMEOUT_MS = 10_000L

    /** The wait before the one retry, or null when this answer is not retried. [retryAfter] is the header in seconds. */
    fun delayMs(status: Int, code: String?, retryAfter: String?): Long? {
        if (status != 503 || code != CODE_UNAVAILABLE) return null
        val seconds = retryAfter?.trim()?.toIntOrNull() ?: return null
        return if (seconds in 0..MAX_RETRY_AFTER_S) seconds * 1000L else null
    }

    /** The code field of an error body `{ error, code }`; null when it is not that shape. */
    fun codeOf(body: String?): String? = try {
        com.google.gson.JsonParser.parseString(body ?: return null).takeIf { it.isJsonObject }?.asJsonObject?.get("code")
            ?.takeIf { it.isJsonPrimitive }?.asString
    } catch (_: Exception) {
        null
    }

    /** Runs the plan step: [attempt] once, and once more after [wait] when the first answer asked for it. Null = no plan. */
    suspend fun run(attempt: suspend () -> PlanAttempt, wait: suspend (Long) -> Unit): BuildPlan? {
        when (val first = attempt()) {
            is PlanAttempt.Ready -> return first.plan
            is PlanAttempt.Failed -> return null
            is PlanAttempt.RetryAfter -> wait(first.delayMs)
        }
        return (attempt() as? PlanAttempt.Ready)?.plan
    }
}
