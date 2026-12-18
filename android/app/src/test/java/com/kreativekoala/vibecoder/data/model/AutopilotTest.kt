package com.kreativekoala.vibecoder.data.model

import com.google.gson.Gson
import com.kreativekoala.vibecoder.util.PushOpen
import com.kreativekoala.vibecoder.util.PushTap
import org.junit.Assert.*
import org.junit.Test
import java.util.Locale

/** Mirrors web/src/lib/autopilot.test.mts: parsing, the result line (never a percentage with too few visitors) and error words. */
class AutopilotTest {
    private val gson = Gson()
    private val id = "00000000-0000-4000-8000-000000000001"
    private fun proposalJson(extra: String = "") = """{"id":"$id","goal":"visitors","status":"measured","change_text":"Make the first screen clearer",
        "reason":"Most visitors leave in seconds.","risk":"layout","created_at":"2026-12-21T09:00:00Z","made_at":"2026-12-21T10:00:00Z",
        "before_value":30,"before_visitors":30,"after_value":45,"after_visitors":45,"verdict":"early","change_percent":50,"can_undo":true$extra}"""
    private fun proposal(extra: String = "") = Autopilot.parseProposal(gson.fromJson(proposalJson(extra), AutopilotProposalDto::class.java))!!
    private fun status(json: String) = Autopilot.parseStatus(gson.fromJson(json, AutopilotStatusDto::class.java))

    @Test fun status_offOrJunk_isHidden() {
        assertNull(status("""{"available":false}"""))
        assertNull(status("""{}"""))
        assertNull(Autopilot.parseStatus(null))
    }

    @Test fun status_goalsFiltered_nowNumbers_currentAndHistoryParsed_badProposalsDropped() {
        val s = status("""{"available":true,"enabled":true,"goal":"returning","goals":["visitors","bogus","returning"],"published":true,
            "now":{"visitors":7},"current":${proposalJson().replace("\"measured\"", "\"making\"")},"history":[${proposalJson()},{"id":"nope"}]}""")!!
        assertEquals(listOf(AutopilotGoal.VISITORS, AutopilotGoal.RETURNING), s.goals)
        assertEquals(AutopilotGoal.RETURNING, s.goal)
        assertEquals(7, s.now[AutopilotGoal.VISITORS])
        assertEquals(0, s.now[AutopilotGoal.SIGNUPS])
        assertEquals(AutopilotProposalStatus.MAKING, s.current?.status)
        assertEquals(1, s.history.size)
        assertTrue(s.shouldPoll)
        assertFalse(s.copy(current = null).shouldPoll)
        assertFalse(s.needsPro)
    }

    @Test fun status_defaults_whenFieldsMissingOrOdd() {
        val s = status("""{"available":true,"goal":"money","goals":[]}""")!!
        assertEquals(AutopilotGoal.VISITORS, s.goal)
        assertEquals(listOf(AutopilotGoal.VISITORS), s.goals)
        assertFalse(s.enabled); assertFalse(s.published)
        assertNull(s.current)
        val noGoals = status("""{"available":true,"needs_pro":true}""")!!
        assertEquals(listOf(AutopilotGoal.VISITORS, AutopilotGoal.RETURNING), noGoals.goals)
        assertTrue(noGoals.needsPro)
        val many = (1..12).joinToString(",") { proposalJson() }
        assertEquals(Autopilot.MAX_HISTORY, status("""{"available":true,"history":[$many]}""")!!.history.size)
    }

    @Test fun proposal_rejectsBadIdGoalStatusOrEmptyText() {
        val dto = gson.fromJson(proposalJson(), AutopilotProposalDto::class.java)
        assertNull(Autopilot.parseProposal(dto.copy(id = "../x")))
        assertNull(Autopilot.parseProposal(dto.copy(goal = "revenue")))
        assertNull(Autopilot.parseProposal(dto.copy(status = "dropped")))
        assertNull(Autopilot.parseProposal(dto.copy(changeText = " ")))
        assertNull(Autopilot.parseProposal(dto.copy(reason = null)))
        val p = Autopilot.parseProposal(dto.copy(risk = "weird", madeAt = "yesterday", errorCode = "x".repeat(99)))!!
        assertEquals(AutopilotRisk.FEATURE, p.risk)
        assertNull(p.madeAt)
        assertEquals(40, p.errorCode!!.length)
        assertEquals("2026-12-21", proposal().madeAt)
    }

    @Test fun resultLine_earlyAndClearShowPercent_tooFewNever_madeShowsDate() {
        assertEquals(AutopilotResult.Early(30, 45, 50), Autopilot.resultLine(proposal()))
        val few = proposal(""","verdict":"too_few","change_percent":200""") // later keys win in Gson
        assertNull(few.changePercent)
        assertEquals(AutopilotResult.TooFew(30, 45), Autopilot.resultLine(few))
        assertEquals(AutopilotResult.Clear(30, 45, -12), Autopilot.resultLine(proposal(""","verdict":"clear","change_percent":-12""")))
        val made = proposal(""","status":"made","verdict":null,"measure_on":"2026-12-29"""")
        assertEquals(AutopilotResult.Pending("2026-12-29"), Autopilot.resultLine(made))
        assertEquals(AutopilotResult.None, Autopilot.resultLine(proposal(""","status":"skipped","verdict":null""")))
        assertEquals(AutopilotResult.None, Autopilot.resultLine(proposal(""","before_value":null""")))
    }

    @Test fun formatPercent_signedInTheLocaleStyle() {
        assertEquals("+50%", Autopilot.formatPercent(50, Locale.US))
        assertEquals("-12%", Autopilot.formatPercent(-12, Locale.US))
        assertEquals("0%", Autopilot.formatPercent(0, Locale.US))
        assertEquals("", Autopilot.formatPercent(null, Locale.US))
        assertTrue(Autopilot.formatPercent(50, Locale.GERMANY).startsWith("+50"))
    }

    @Test fun errors_knownCodesKeepTheirWords_elseGeneric() {
        assertEquals(AutopilotError.LATER_CHANGES, AutopilotError.of("later_changes"))
        assertEquals(AutopilotError.NEEDS_PRO, AutopilotError.of("needs_pro"))
        assertEquals(AutopilotError.NOT_PUBLISHED, AutopilotError.of("not_published"))
        assertEquals(AutopilotError.GENERIC, AutopilotError.of("server_error"))
        assertEquals(AutopilotError.GENERIC, AutopilotError.of("generic"))
        assertEquals(AutopilotError.GENERIC, AutopilotError.of(null))
    }

    @Test fun codeFromBody_readsShortCodesOnly() {
        assertEquals("later_changes", Autopilot.codeFromBody("""{"error":"later_changes","code":"later_changes","laterChanges":true}"""))
        assertEquals("needs_pro", Autopilot.codeFromBody("""{"error":"needs_pro"}"""))
        assertNull(Autopilot.codeFromBody("""{"error":"Sign in again."}"""))
        assertNull(Autopilot.codeFromBody("<html>"))
        assertNull(Autopilot.codeFromBody(null))
    }

    @Test fun hiddenOn401_403_404_503Only() {
        listOf(401, 403, 404, 503).forEach { assertTrue("$it", Autopilot.hidesCard(it)) }
        listOf(400, 402, 409, 500).forEach { assertFalse("$it", Autopilot.hidesCard(it)) }
    }

    @Test fun settingRequest_leavesUnsetFieldsOut() {
        assertEquals("""{"enabled":false}""", gson.toJson(AutopilotSettingRequest(enabled = false)))
        assertEquals("""{"goal":"signups","lang":"sw"}""", gson.toJson(AutopilotSettingRequest(goal = "signups", lang = "sw")))
        assertEquals("""{}""", gson.toJson(AutopilotUndoRequest()))
        assertEquals("""{"confirm":true}""", gson.toJson(AutopilotUndoRequest(true)))
    }

    @Test fun pushTap_marksAutopilotNoticesOnly() {
        assertEquals(PushTap(id, "other", autopilot = true), PushOpen.parse(id, "other", null, "1"))
        assertEquals(PushTap(id, "other"), PushOpen.parse(id, "other", null, null))
        assertEquals(PushTap(id, "build_ready"), PushOpen.parse(id, "build_ready", null, "1"))
        assertEquals(PushTap(null, "other"), PushOpen.parse("../x", "other", null, "1"))
    }
}
