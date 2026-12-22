package com.kreativekoala.vibecoder.ui.create

import com.kreativekoala.vibecoder.data.model.BuildPlan
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PlanFirstTest {
    @Test fun editedOutlineIsCleanedAndCompared() {
        val p = PlanPolicy.cleanEdited(BuildPlan("  A shop. ", listOf("Menu", " ", " Orders  by phone "), " warm "))!!
        assertEquals(BuildPlan("A shop.", listOf("Menu", "Orders by phone"), "warm"), p)
        assertNull(PlanPolicy.cleanEdited(BuildPlan(" ", listOf(""), "x")))
        assertEquals(PlanPolicy.MAX_FEATURES, PlanPolicy.cleanEdited(BuildPlan("s", List(20) { "f" }, ""))!!.features!!.size)
        assertTrue(PlanPolicy.samePlan(BuildPlan("a", listOf("b"), "c"), BuildPlan("a", listOf("b"), "c")))
        assertFalse(PlanPolicy.samePlan(BuildPlan("a", listOf("b"), "c"), BuildPlan("a", null, "c")))
    }

    @Test fun approvedStepsAreAppendedWithinTheLimit() {
        assertEquals("make it blue\n\n${PlanPolicy.STEPS_HEADING}\n- Change the colours", PlanPolicy.changeWithPlan("make it blue", listOf("Change the colours", " ")))
        assertEquals("make it blue", PlanPolicy.changeWithPlan("make it blue", emptyList()))
        assertTrue(PlanPolicy.changeWithPlan("w".repeat(1900), listOf("a".repeat(150), "b".repeat(150))).length <= 2000)
        assertEquals("w".repeat(1995), PlanPolicy.changeWithPlan("w".repeat(1995), listOf("abc")))
        assertFalse(PlanPolicy.shouldPlanChange("make it blue"))
        assertTrue(PlanPolicy.shouldPlanChange("x".repeat(161)))
    }

    @Test fun aLongStepIsKeptWhole() {
        val step = "Add a split screen that lets the person choose how many people share the bill, shows each share rounded up to the cent, and keeps the last choice so the next bill opens with the same number of people"
        assertTrue(step.length > 160)
        assertEquals("make it\n\n${PlanPolicy.STEPS_HEADING}\n- $step", PlanPolicy.changeWithPlan("make it", listOf(step)))
        assertEquals(PlanPolicy.MAX_STEP, PlanPolicy.changeWithPlan("", listOf("a".repeat(900))).substringAfter("- ").length)
    }

    @Test fun gateSendsShortOrChipChangesStraightThrough() = runTest {
        var fetched = 0
        val c = ChangePlanController(TestScope(testScheduler), enabled = { true }) { _, _ -> fetched++; "s" to listOf("step") }
        val sent = mutableListOf<Pair<String, String?>>()
        c.submit("p1", "make it blue", null) { w, v -> sent += w to v }
        c.submit("p1", "x".repeat(200), "next_step_chip") { w, v -> sent += w to v }
        c.submit(null, "x".repeat(200), null) { w, v -> sent += w to v }
        advanceUntilIdle()
        assertEquals(3, sent.size); assertEquals(0, fetched)
    }

    @Test fun longTypedChangeShowsItsPlanThenSendsTheApprovedSteps() = runTest {
        val c = ChangePlanController(TestScope(testScheduler), enabled = { true }) { _, _ -> "Dark mode." to listOf("Add a switch", "Remember it") }
        val sent = mutableListOf<String>()
        val words = "x".repeat(200)
        c.submit("p1", words, null) { w, _ -> sent += w }; advanceUntilIdle()
        assertTrue(c.state.value is ChangePlanState.Ready); assertTrue(sent.isEmpty())
        c.go(listOf("Add a switch")) { w, _ -> sent += w }
        assertEquals(PlanPolicy.changeWithPlan(words, listOf("Add a switch")), sent.single())
        assertEquals(ChangePlanState.Idle, c.state.value)
        c.submit("p1", words, null) { w, _ -> sent += w }; advanceUntilIdle()
        assertEquals(words, c.cancel()); assertEquals(1, sent.size)
        val failing = ChangePlanController(TestScope(testScheduler), enabled = { true }) { _, _ -> null }
        failing.submit("p1", words, null) { w, _ -> sent += w }; advanceUntilIdle()
        assertEquals(words, sent.last()); assertEquals(ChangePlanState.Idle, failing.state.value)
    }
}
