package com.kreativekoala.vibecoder.ui.apps.autopilot

import com.kreativekoala.vibecoder.data.model.AutopilotError
import com.kreativekoala.vibecoder.data.model.AutopilotGoal
import com.kreativekoala.vibecoder.data.model.AutopilotProposal
import com.kreativekoala.vibecoder.data.model.AutopilotProposalStatus
import com.kreativekoala.vibecoder.data.model.AutopilotRisk
import com.kreativekoala.vibecoder.data.model.AutopilotStatus
import com.kreativekoala.vibecoder.data.repository.AutopilotApi
import com.kreativekoala.vibecoder.data.repository.AutopilotCall
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AutopilotControllerTest {
    private val pid = "00000000-0000-4000-8000-0000000000aa"

    private fun proposal(status: AutopilotProposalStatus, canUndo: Boolean = false) = AutopilotProposal(
        id = pid, goal = AutopilotGoal.VISITORS, status = status, changeText = "Clearer first screen", reason = "People leave fast.",
        risk = AutopilotRisk.LAYOUT, createdAt = "2026-12-21T09:00:00Z", madeAt = null, revertedAt = null, expiresAt = null, measureOn = null,
        before = null, beforeVisitors = null, after = null, afterVisitors = null, verdict = null, changePercent = null, manualChange = false,
        canUndo = canUndo, errorCode = null
    )

    private fun status(current: AutopilotProposal? = null, enabled: Boolean = true) = AutopilotStatus(
        enabled = enabled, goal = AutopilotGoal.VISITORS, goals = listOf(AutopilotGoal.VISITORS, AutopilotGoal.RETURNING), published = true,
        needsPro = false, now = mapOf(AutopilotGoal.VISITORS to 12), current = current, history = emptyList()
    )

    private class FakeApi : AutopilotApi {
        val statuses = ArrayDeque<AutopilotCall<AutopilotStatus?>>()
        var last: AutopilotCall<AutopilotStatus?> = AutopilotCall.Ok(null)
        var statusCalls = 0
        val configureCalls = mutableListOf<Triple<Boolean?, String?, String?>>()
        var configureResult: AutopilotCall<Unit> = AutopilotCall.Ok(Unit)
        val approveCalls = mutableListOf<String>()
        val skipCalls = mutableListOf<String>()
        val undoCalls = mutableListOf<Pair<String, Boolean>>()
        val undoResults = ArrayDeque<AutopilotCall<Unit>>()
        override suspend fun status(projectId: String): AutopilotCall<AutopilotStatus?> { statusCalls++; if (statuses.isNotEmpty()) last = statuses.removeFirst(); return last }
        override suspend fun configure(projectId: String, enabled: Boolean?, goal: String?, lang: String?): AutopilotCall<Unit> { configureCalls += Triple(enabled, goal, lang); return configureResult }
        override suspend fun approve(projectId: String, proposalId: String): AutopilotCall<Unit> { approveCalls += proposalId; return AutopilotCall.Ok(Unit) }
        override suspend fun skip(projectId: String, proposalId: String): AutopilotCall<Unit> { skipCalls += proposalId; return AutopilotCall.Ok(Unit) }
        override suspend fun undo(projectId: String, proposalId: String, confirm: Boolean): AutopilotCall<Unit> {
            undoCalls += proposalId to confirm; return undoResults.removeFirstOrNull() ?: AutopilotCall.Ok(Unit)
        }
    }

    private fun TestScope.controller(api: FakeApi) = AutopilotController(api, this, lang = { "sw" }, pollMs = 4_000)

    @Test fun hidden_whenOffForThisAccount_orNotTheCreator_orFirstLoadFails() = runTest {
        for (r in listOf<AutopilotCall<AutopilotStatus?>>(AutopilotCall.Ok(null), AutopilotCall.Hidden, AutopilotCall.Failed("server_error"))) {
            val api = FakeApi().apply { statuses += r }
            val c = controller(api); c.load("p1"); advanceUntilIdle()
            assertNull(r.toString(), c.state.value.status)
        }
    }

    @Test fun turnOn_sendsTheGoalAndTheUiLanguage_thenReloads() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status(enabled = false)); statuses += AutopilotCall.Ok(status()) }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        assertFalse(c.state.value.status!!.enabled)
        c.turnOn(); advanceUntilIdle()
        assertEquals(listOf(Triple(true, "visitors", "sw")), api.configureCalls)
        assertTrue(c.state.value.status!!.enabled)
        assertFalse(c.state.value.busy)
    }

    @Test fun setGoal_andTurnOff_sendOnlyWhatChanges() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status()) }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.setGoal(AutopilotGoal.RETURNING); advanceUntilIdle()
        c.turnOff(); advanceUntilIdle()
        assertEquals(listOf(Triple(null, "returning", "sw"), Triple(false, null, null)), api.configureCalls)
    }

    @Test fun refusedAction_showsTheCodesWords() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status(enabled = false)); configureResult = AutopilotCall.Failed("needs_pro") }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.turnOn(); advanceUntilIdle()
        assertEquals(AutopilotError.NEEDS_PRO, c.state.value.error)
        api.configureResult = AutopilotCall.Failed("no_credits")
        c.turnOn(); advanceUntilIdle()
        assertEquals(AutopilotError.NO_CREDITS, c.state.value.error)
        api.configureResult = AutopilotCall.Failed("teapot")
        c.turnOn(); advanceUntilIdle()
        assertEquals(AutopilotError.GENERIC, c.state.value.error)
    }

    @Test fun approve_pollsEvery4sWhileMaking_thenTellsTheScreenTheAppChanged() = runTest {
        val api = FakeApi().apply {
            statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.PROPOSED)))
            statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.MAKING)))  // after approve
            statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.MAKING)))  // first poll
            statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.MADE, canUndo = true)))  // second poll
        }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.approve(pid); runCurrent()
        assertEquals(listOf(pid), api.approveCalls)
        assertEquals(AutopilotProposalStatus.MAKING, c.state.value.status!!.current!!.status)
        assertEquals(0, c.appChanged.value)
        advanceTimeBy(4_001); runCurrent()
        assertEquals(3, api.statusCalls)
        assertEquals(0, c.appChanged.value)
        advanceTimeBy(4_000); runCurrent()
        assertEquals(AutopilotProposalStatus.MADE, c.state.value.status!!.current!!.status)
        assertEquals(1, c.appChanged.value)
        advanceTimeBy(20_000); runCurrent()
        assertEquals("polling stops once the change landed", 4, api.statusCalls)
    }

    @Test fun skip_callsSkip() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.PROPOSED))) }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.skip(pid); advanceUntilIdle()
        assertEquals(listOf(pid), api.skipCalls)
    }

    @Test fun undo_withLaterChanges_asksFirst_thenRepeatsWithConfirm() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.MADE, canUndo = true))); undoResults += AutopilotCall.Failed("later_changes") }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.undo(pid); advanceUntilIdle()
        assertEquals(pid, c.state.value.confirmUndo)
        assertNull("asking is not an error", c.state.value.error)
        assertEquals(0, c.appChanged.value)
        c.confirmUndo(); advanceUntilIdle()
        assertEquals(listOf(pid to false, pid to true), api.undoCalls)
        assertNull(c.state.value.confirmUndo)
        assertEquals(1, c.appChanged.value)
    }

    @Test fun undo_dismissed_changesNothing() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.MADE, canUndo = true))); undoResults += AutopilotCall.Failed("later_changes") }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.undo(pid); advanceUntilIdle()
        c.dismissUndo()
        assertNull(c.state.value.confirmUndo)
        assertEquals(1, api.undoCalls.size)
        assertEquals(0, c.appChanged.value)
    }

    @Test fun undo_failure_showsItsWords() = runTest {
        val api = FakeApi().apply { statuses += AutopilotCall.Ok(status(proposal(AutopilotProposalStatus.MADE, canUndo = true))); undoResults += AutopilotCall.Failed("revert_failed") }
        val c = controller(api); c.load("p1"); advanceUntilIdle()
        c.undo(pid); advanceUntilIdle()
        assertEquals(AutopilotError.REVERT_FAILED, c.state.value.error)
        assertEquals(0, c.appChanged.value)
    }
}
