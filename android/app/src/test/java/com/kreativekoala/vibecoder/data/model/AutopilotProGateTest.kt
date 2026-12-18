package com.kreativekoala.vibecoder.data.model

import com.google.gson.Gson
import org.junit.Assert.*
import org.junit.Test

/** Autopilot as a Pro feature: pro_gate, paused and grandfathered_until, and what the card adds for them (Autopilot.proView). */
class AutopilotProGateTest {
    private val gson = Gson()
    private fun status(json: String) = Autopilot.parseStatus(gson.fromJson(json, AutopilotStatusDto::class.java))!!

    private val needsProJson = """"available":true,"enabled":false,"published":true,"needs_pro":true"""
    private val pausedJson = """"available":true,"enabled":true,"published":true,"needs_pro":false,"paused":true"""
    private val grandfatheredJson = """"available":true,"enabled":true,"published":true,"needs_pro":false,"grandfathered_until":"2027-01-31T00:00:00Z""""

    @Test fun gateMissing_everyProFieldIgnored_cardUnchanged() {
        for (body in listOf(needsProJson, pausedJson, grandfatheredJson)) {
            val s = status("{$body}")
            assertFalse(s.proGate)
            assertFalse(s.paused)
            assertNull(s.grandfatheredUntil)
            assertEquals(AutopilotProView.NONE, Autopilot.proView(s))
            assertEquals(AutopilotProView.NONE, Autopilot.proView(s, AutopilotError.NEEDS_PRO))
        }
    }

    @Test fun gateFalse_sameAsMissing() {
        for (body in listOf(needsProJson, pausedJson, grandfatheredJson)) {
            val s = status("""{$body,"pro_gate":false}""")
            assertEquals(status("{$body}"), s)
            assertEquals(AutopilotProView.NONE, Autopilot.proView(s, AutopilotError.NEEDS_PRO))
        }
    }

    @Test fun gateMissing_parsesExactlyAsBeforeTheseFields() {
        val s = status("{$needsProJson}")
        // The fields the card used before are untouched, and the new ones keep their defaults.
        assertTrue(s.needsPro); assertFalse(s.enabled); assertTrue(s.published)
        assertEquals(AutopilotStatus(enabled = false, goal = s.goal, goals = s.goals, published = true, needsPro = true, now = s.now, current = null, history = emptyList()), s)
    }

    @Test fun gateOn_needsPro_showsBuyAndOfferSlot_noNotice() {
        val v = Autopilot.proView(status("""{$needsProJson,"pro_gate":true}"""))
        assertNull(v.notice)
        assertTrue(v.showBuyPro)
        assertTrue(v.offerSlot)
        assertFalse(v.hideWaiting)
    }

    @Test fun gateOn_needsProButNotPublished_keepsThePublishFirstMessageOnly() {
        val v = Autopilot.proView(status("""{"available":true,"enabled":false,"published":false,"needs_pro":true,"pro_gate":true}"""))
        assertFalse(v.showBuyPro)
        assertFalse(v.offerSlot)
    }

    @Test fun gateOn_paused_noticeBuyOfferAndNoWaitingLine() {
        val s = status("""{$pausedJson,"pro_gate":true}""")
        assertTrue(s.paused)
        val v = Autopilot.proView(s)
        assertEquals(AutopilotProNotice.Paused, v.notice)
        assertTrue(v.showBuyPro)
        assertTrue(v.offerSlot)
        assertTrue(v.hideWaiting)
    }

    @Test fun gateOn_grandfathered_noticeWithDay_noBuy() {
        val s = status("""{$grandfatheredJson,"pro_gate":true}""")
        assertEquals("2027-01-31", s.grandfatheredUntil)
        val v = Autopilot.proView(s)
        assertEquals(AutopilotProNotice.Grandfathered("2027-01-31"), v.notice)
        assertFalse(v.showBuyPro)
        assertFalse(v.offerSlot)
        assertFalse(v.hideWaiting)
    }

    @Test fun gateOn_badGrandfatherDate_dropped() {
        val s = status("""{"available":true,"enabled":true,"published":true,"pro_gate":true,"grandfathered_until":"soon"}""")
        assertNull(s.grandfatheredUntil)
        assertEquals(AutopilotProView.NONE, Autopilot.proView(s))
    }

    @Test fun gateOn_pausedWinsOverGrandfathered() {
        val s = status("""{$pausedJson,"pro_gate":true,"grandfathered_until":"2027-01-31T00:00:00Z"}""")
        assertEquals(AutopilotProNotice.Paused, Autopilot.proView(s).notice)
    }

    @Test fun gateOn_a402NeedsProOnApprove_showsBuy() {
        val s = status("""{"available":true,"enabled":true,"published":true,"pro_gate":true}""")
        assertFalse(Autopilot.proView(s).showBuyPro)
        assertTrue(Autopilot.proView(s, AutopilotError.NEEDS_PRO).showBuyPro)
        assertFalse(Autopilot.proView(s, AutopilotError.GENERIC).showBuyPro)
        assertEquals(AutopilotError.NEEDS_PRO, AutopilotError.of(Autopilot.codeFromBody("""{"code":"needs_pro"}""")))
    }
}
