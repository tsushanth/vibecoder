package com.kreativekoala.vibecoder.analytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivationStepsTest {
    private class MapStore : ActivationSteps.Store {
        val m = mutableMapOf<String, String>()
        override fun get(key: String) = m[key]
        override fun put(key: String, value: String) { m[key] = value }
    }

    @Test fun freshInstallSendsEachStepOnce() {
        val sent = mutableListOf<String>()
        val t = ActivationSteps.Tracker(MapStore()) { sent += it; true }
        t.start(freshInstall = true)
        t.step(ActivationSteps.CTA_WITH_IDEA)
        t.step(ActivationSteps.CTA_WITH_IDEA)
        t.step(ActivationSteps.SIGNED_IN)
        t.start(freshInstall = true) // next app start
        assertEquals(listOf("act_first_open", "act_landing_cta_idea", "act_signed_in"), sent)
    }

    @Test fun olderInstallsSendUpdNames() {
        val sent = mutableListOf<String>()
        val t = ActivationSteps.Tracker(MapStore()) { sent += it; true }
        t.start(freshInstall = false)
        t.step(ActivationSteps.BUILD_STARTED)
        assertEquals(listOf("act_first_open_upd", "act_build_started_upd"), sent)
    }

    @Test fun freshnessIsDecidedOnce() {
        val store = MapStore()
        val sent = mutableListOf<String>()
        ActivationSteps.Tracker(store) { sent += it; true }.start(freshInstall = true)
        // After an app update the package times differ; the install stays "fresh".
        val t = ActivationSteps.Tracker(store) { sent += it; true }
        t.start(freshInstall = false)
        t.step(ActivationSteps.CORE_DONE)
        assertEquals(listOf("act_first_open", "act_core_done"), sent)
    }

    @Test fun unsentStepsStayPendingAndGoOnTheNextStart() {
        val store = MapStore()
        var online = false
        val sent = mutableListOf<String>()
        val t = ActivationSteps.Tracker(store) { if (online) { sent += it; true } else false }
        t.start(freshInstall = true)
        t.step(ActivationSteps.IDEA_TYPED)
        assertTrue(sent.isEmpty())
        online = true
        ActivationSteps.Tracker(store) { sent += it; true }.start(freshInstall = true)
        assertEquals(listOf("act_first_open", "act_landing_idea_typed"), sent)
    }

    @Test fun unknownNamesAreIgnored() {
        val sent = mutableListOf<String>()
        val t = ActivationSteps.Tracker(MapStore()) { sent += it; true }
        t.step("act_anything")
        t.step(ActivationSteps.EXAMPLE_TAP) // a tap is not a once-per-install step
        assertTrue(sent.isEmpty())
    }

    @Test fun namesFitTheCounterTable() {
        (ActivationSteps.STEPS + ActivationSteps.TAPS).forEach {
            assertTrue(it, it.startsWith("act_") && it.matches(Regex("[a-z_]+")) && (it + "_upd.robot.prtest").length <= 64)
        }
        assertFalse(ActivationSteps.STEPS.any { it in ActivationSteps.TAPS })
    }
}
