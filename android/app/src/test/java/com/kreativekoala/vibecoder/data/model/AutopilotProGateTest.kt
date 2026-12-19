package com.kreativekoala.vibecoder.data.model

import com.google.gson.Gson
import org.junit.Assert.*
import org.junit.Test

/** Autopilot credits behind the Pro gate: pro_gate, credits, needs_pro, paused, the 402 codes, and what the card adds (Autopilot.proView). */
class AutopilotProGateTest {
    private val gson = Gson()
    private fun status(json: String) = Autopilot.parseStatus(gson.fromJson(json, AutopilotStatusDto::class.java))!!

    private fun credits(plan: String, left: Int, grant: Int) =
        """"credits":{"plan":"$plan","left":$left,"grant":$grant,"spent":${grant - left},"resets_at":"2027-01-01T00:00:00.000Z","cost":{"idea":1,"change":3,"undo":0},"pro_grant":250}"""

    private val on = """"available":true,"enabled":true,"published":true"""
    private val needsProJson = """"available":true,"enabled":false,"published":true,"needs_pro":true"""
    private val pausedJson = """$on,"needs_pro":false,"paused":true"""

    // ---- parse ----

    @Test fun parse_creditsPresent() {
        val s = status("""{$on,"pro_gate":true,${credits("free", 7, 20)}}""")
        assertEquals(AutopilotCredits(plan = AutopilotPlan.FREE, left = 7, grant = 20, spent = 13, resetsAt = "2027-01-01", ideaCost = 1, changeCost = 3, proGrant = 250), s.credits)
        val p = status("""{$on,"pro_gate":true,${credits("pro", 240, 250)}}""").credits!!
        assertEquals(AutopilotPlan.PRO, p.plan); assertEquals(240, p.left); assertEquals(250, p.grant)
    }

    @Test fun parse_creditsNull() {
        val s = status("""{$on,"pro_gate":true,"credits":null}""")
        assertNull(s.credits)
        assertTrue(s.proGate)
    }

    @Test fun parse_creditsMissing() {
        assertNull(status("""{$on,"pro_gate":true}""").credits)
    }

    @Test fun parse_creditsIgnoredWhileGateOffOrMissing() {
        assertNull(status("""{$on,${credits("free", 7, 20)}}""").credits)
        assertNull(status("""{$on,"pro_gate":false,${credits("free", 7, 20)}}""").credits)
    }

    @Test fun parse_creditsDefaultsAndBadValues() {
        // Only plan, left and resets_at are required; the rest fall back to today's defaults.
        val c = status("""{$on,"pro_gate":true,"credits":{"plan":"free","left":-2,"resets_at":"2027-01-01T00:00:00Z"}}""").credits!!
        assertEquals(AutopilotCredits(AutopilotPlan.FREE, left = 0, grant = 20, spent = 0, resetsAt = "2027-01-01", ideaCost = 1, changeCost = 3, proGrant = 250), c)
        assertEquals(250, status("""{$on,"pro_gate":true,"credits":{"plan":"pro","left":5,"resets_at":"2027-01-01T00:00:00Z"}}""").credits!!.grant)
        assertNull(status("""{$on,"pro_gate":true,"credits":{"plan":"gold","left":5,"resets_at":"2027-01-01T00:00:00Z"}}""").credits)
        assertNull(status("""{$on,"pro_gate":true,"credits":{"plan":"free","resets_at":"2027-01-01T00:00:00Z"}}""").credits)
        assertNull(status("""{$on,"pro_gate":true,"credits":{"plan":"free","left":5,"resets_at":"soon"}}""").credits)
    }

    @Test fun parse_grandfatheredUntilIsIgnored() {
        // The server now always sends null; an old value must not bring back the grace notice.
        val s = status("""{$on,"pro_gate":true,"grandfathered_until":"2027-01-31T00:00:00Z",${credits("free", 7, 20)}}""")
        assertNull(Autopilot.proView(s).out)
    }

    // ---- what to show: gate off (no change) ----

    @Test fun gateOff_cardUnchanged() {
        for (body in listOf(needsProJson, pausedJson, on)) {
            for (gate in listOf("", ""","pro_gate":false""")) {
                val s = status("{$body$gate,${credits("free", 0, 20)}}")
                assertFalse(s.proGate); assertFalse(s.paused); assertNull(s.credits)
                for (e in listOf(null, AutopilotError.NEEDS_PRO, AutopilotError.NO_CREDITS, AutopilotError.GENERIC))
                    assertEquals(AutopilotProView.NONE, Autopilot.proView(s, e))
            }
        }
    }

    @Test fun gateOff_parsesExactlyAsBeforeTheseFields() {
        val s = status("{$needsProJson}")
        assertEquals(AutopilotStatus(enabled = false, goal = s.goal, goals = s.goals, published = true, needsPro = true, now = s.now, current = null, history = emptyList()), s)
        assertEquals(s, status("""{$needsProJson,"pro_gate":false,"paused":true,${credits("free", 0, 20)}}"""))
    }

    // ---- what to show: gate on ----

    @Test fun free_withBalance_balanceAndCosts_noExplanation() {
        val s = status("""{$on,"pro_gate":true,"needs_pro":false,${credits("free", 12, 20)}}""")
        val v = Autopilot.proView(s)
        assertEquals(12, v.balance!!.left); assertEquals("2027-01-01", v.balance!!.resetsAt)
        assertEquals(1, v.ideaCost); assertEquals(3, v.approveCost)
        assertNull(v.out)
        assertFalse(v.showBuyPro); assertFalse(v.offerSlot); assertFalse(v.hideWaiting); assertFalse(v.hideError)
    }

    @Test fun free_atZero_needsPro_explanationBuyAndOffer() {
        val v = Autopilot.proView(status("""{$needsProJson,"pro_gate":true,"needs_pro_reason":"credits",${credits("free", 0, 20)}}"""))
        assertEquals(AutopilotOutOfCredits.Free(grant = 20, resetsAt = "2027-01-01", proGrant = 250), v.out)
        assertTrue(v.showBuyPro); assertTrue(v.offerSlot)
        assertEquals(0, v.balance!!.left)
    }

    @Test fun free_atZero_paused_hidesWaitingLine() {
        val v = Autopilot.proView(status("""{$pausedJson,"pro_gate":true,"needs_pro":true,${credits("free", 0, 20)}}"""))
        assertTrue(v.out is AutopilotOutOfCredits.Free)
        assertTrue(v.showBuyPro); assertTrue(v.hideWaiting)
    }

    @Test fun free_needsProButNotPublished_keepsThePublishFirstMessageOnly() {
        val v = Autopilot.proView(status("""{"available":true,"enabled":false,"published":false,"needs_pro":true,"pro_gate":true,${credits("free", 0, 20)}}"""))
        assertNull(v.out); assertFalse(v.showBuyPro); assertFalse(v.offerSlot)
    }

    @Test fun pro_withBalance_balanceAndCosts_noBuy() {
        val v = Autopilot.proView(status("""{$on,"pro_gate":true,${credits("pro", 240, 250)}}"""))
        assertEquals(240, v.balance!!.left)
        assertEquals(1, v.ideaCost); assertEquals(3, v.approveCost)
        assertNull(v.out); assertFalse(v.showBuyPro); assertFalse(v.offerSlot)
    }

    @Test fun pro_atZero_paused_explanationWithoutBuy() {
        val v = Autopilot.proView(status("""{$pausedJson,"pro_gate":true,${credits("pro", 0, 250)}}"""))
        assertEquals(AutopilotOutOfCredits.Pro(grant = 250, resetsAt = "2027-01-01"), v.out)
        assertFalse(v.showBuyPro); assertFalse(v.offerSlot); assertTrue(v.hideWaiting)
    }

    // ---- 402 ----

    @Test fun http402_codesMapToTheirErrors() {
        val free = """{"code":"needs_pro","reason":"credits","cost":3,"left":1,"resets_at":"2027-01-01T00:00:00.000Z"}"""
        val pro = """{"code":"no_credits","reason":"credits","cost":3,"left":2,"resets_at":"2027-01-01T00:00:00.000Z"}"""
        assertEquals(AutopilotError.NEEDS_PRO, AutopilotError.of(Autopilot.codeFromBody(free)))
        assertEquals(AutopilotError.NO_CREDITS, AutopilotError.of(Autopilot.codeFromBody(pro)))
    }

    @Test fun http402_needsPro_freeExplanationWithBuy_errorLineHidden() {
        val s = status("""{$on,"pro_gate":true,${credits("free", 2, 20)}}""")
        val v = Autopilot.proView(s, AutopilotError.NEEDS_PRO)
        assertEquals(AutopilotOutOfCredits.Free(20, "2027-01-01", 250), v.out)
        assertTrue(v.showBuyPro); assertTrue(v.hideError)
    }

    @Test fun http402_noCredits_proExplanationWithoutBuy_errorLineHidden() {
        val s = status("""{$on,"pro_gate":true,${credits("pro", 2, 250)}}""")
        val v = Autopilot.proView(s, AutopilotError.NO_CREDITS)
        assertEquals(AutopilotOutOfCredits.Pro(250, "2027-01-01"), v.out)
        assertFalse(v.showBuyPro); assertFalse(v.offerSlot); assertTrue(v.hideError)
    }

    @Test fun otherErrors_doNotTriggerTheExplanation() {
        val s = status("""{$on,"pro_gate":true,${credits("free", 5, 20)}}""")
        val v = Autopilot.proView(s, AutopilotError.GENERIC)
        assertNull(v.out); assertFalse(v.showBuyPro); assertFalse(v.hideError)
    }

    @Test fun gateOn_creditsMissing_fallsBackToGetProOnNeedsPro() {
        val v = Autopilot.proView(status("""{$needsProJson,"pro_gate":true}"""))
        assertNull(v.balance); assertNull(v.out); assertNull(v.approveCost)
        assertTrue(v.showBuyPro)
        assertFalse(Autopilot.proView(status("""{$on,"pro_gate":true}"""), AutopilotError.NO_CREDITS).showBuyPro)
    }
}
