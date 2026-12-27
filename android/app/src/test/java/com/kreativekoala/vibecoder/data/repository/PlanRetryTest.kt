package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.BuildPlan
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlanRetryTest {
    @Test fun onlyPlanUnavailableWithAShortRetryAfterIsRetried() {
        assertEquals(5_000L, PlanRetry.delayMs(503, "plan_unavailable", "5"))
        assertEquals(10_000L, PlanRetry.delayMs(503, "plan_unavailable", " 10 "))
        assertNull("no Retry-After", PlanRetry.delayMs(503, "plan_unavailable", null))
        assertNull("too long", PlanRetry.delayMs(503, "plan_unavailable", "11"))
        assertNull("an HTTP date is not seconds", PlanRetry.delayMs(503, "plan_unavailable", "Sun, 27 Dec 2026 05:00:00 GMT"))
        assertNull(PlanRetry.delayMs(503, "plan_not_configured", null))
        assertNull(PlanRetry.delayMs(503, "paused", "600"))
        assertNull(PlanRetry.delayMs(503, "budget_unavailable", "120"))
        assertNull(PlanRetry.delayMs(422, "plan_no_idea", null))
        assertNull(PlanRetry.delayMs(502, "plan_unavailable", "5"))
    }

    @Test fun theCodeIsReadFromTheErrorBody() {
        assertEquals("plan_unavailable", PlanRetry.codeOf("""{"error":"Could not plan","code":"plan_unavailable"}"""))
        assertNull(PlanRetry.codeOf("""{"error":"x"}"""))
        assertNull(PlanRetry.codeOf("not json"))
        assertNull(PlanRetry.codeOf("[1]"))
        assertNull(PlanRetry.codeOf(null))
    }

    private val plan = BuildPlan(summary = "A todo app", features = listOf("lists"))

    @Test fun oneRetryAfterTheServersWait_thenNoMore() = runTest {
        val waits = mutableListOf<Long>()
        var calls = 0
        assertEquals(plan, PlanRetry.run({ if (++calls == 1) PlanAttempt.RetryAfter(5_000) else PlanAttempt.Ready(plan) }, { waits += it }))
        assertEquals(listOf(5_000L), waits)
        calls = 0
        assertNull(PlanRetry.run({ calls++; PlanAttempt.RetryAfter(5_000) }, { }))
        assertEquals(2, calls)
        calls = 0
        assertNull(PlanRetry.run({ calls++; PlanAttempt.Failed }, { error("no wait") }))
        assertEquals(1, calls)
    }
}
