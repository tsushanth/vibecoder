package com.kreativekoala.vibecoder.lifecycle

import com.kreativekoala.vibecoder.BuildConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LifecycleGateTest {
    private val url = "https://x.supabase.co/functions/v1/lifecycle"

    @Test fun `the debug build keeps the flag off`() {
        // Owner 2026-12-18: release builds are ON (build.gradle.kts). Unit tests run the debug build type: public endpoint compiled
        // in, the key maybe (from ~/.gradle/gradle.properties), the flag off. A test build made with -PlifecycleDefault=true fails this on purpose.
        assertEquals("https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle", BuildConfig.LIFECYCLE_BASE_URL)
        assertFalse(BuildConfig.LIFECYCLE_DEFAULT)
        assertTrue(BuildConfig.LIFECYCLE_VERSION.endsWith("-debug"))
        assertFalse(LifecycleGate.featureOn(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY, null, BuildConfig.LIFECYCLE_DEFAULT))
    }

    @Test fun `off by default even with an endpoint and key`() {
        assertFalse(LifecycleGate.featureOn(url, "KEY12345", null, false))
    }

    @Test fun `on needs the flag, an https endpoint and a key`() {
        assertTrue(LifecycleGate.featureOn(url, "KEY12345", null, true))
        assertFalse(LifecycleGate.featureOn("", "KEY12345", null, true))
        assertFalse(LifecycleGate.featureOn(url, "", null, true))
        assertFalse(LifecycleGate.featureOn("http://example.com", "KEY12345", null, true))
    }

    @Test fun `the local override wins either way but never beats a missing endpoint`() {
        assertTrue(LifecycleGate.featureOn(url, "KEY12345", true, false))
        assertFalse(LifecycleGate.featureOn(url, "KEY12345", false, true))
        assertFalse(LifecycleGate.featureOn("", "", true, true))
    }

    private val S = ConsentState.UNSET
    private val ON = ConsentState.GRANTED
    private val OFF = ConsentState.DECLINED

    @Test fun `outside the EEA the record starts once the notice was shown, and not before`() {
        assertFalse("notice not shown yet", LifecycleGate.active(true, S, requiresAllow = false, noticeShown = false))
        assertTrue(LifecycleGate.active(true, S, requiresAllow = false, noticeShown = true))
    }

    @Test fun `inside the EEA, UK and Switzerland nothing runs until Allow, notice shown or not`() {
        assertFalse(LifecycleGate.active(true, S, requiresAllow = true, noticeShown = false))
        assertFalse(LifecycleGate.active(true, S, requiresAllow = true, noticeShown = true))
        assertTrue("Allow tapped", LifecycleGate.active(true, ON, requiresAllow = true, noticeShown = true))
    }

    @Test fun `turning it off in Account wins in both groups`() {
        for (eea in listOf(true, false)) for (shown in listOf(true, false)) assertFalse(LifecycleGate.active(true, OFF, eea, shown))
    }

    @Test fun `the Account switch on works before the notice and in both groups`() {
        for (eea in listOf(true, false)) for (shown in listOf(true, false)) assertTrue(LifecycleGate.active(true, ON, eea, shown))
    }

    @Test fun `with the feature off nothing runs whatever the choice`() {
        for (c in ConsentState.values()) for (eea in listOf(true, false)) for (shown in listOf(true, false)) assertFalse(LifecycleGate.active(false, c, eea, shown))
    }

    @Test fun `the notice appears once, after sign-in, only while the feature is on and nothing was chosen`() {
        assertTrue(LifecycleGate.shouldShowNotice(true, S, noticeDone = false, inApp = true))
        assertFalse("feature off: never shown", LifecycleGate.shouldShowNotice(false, S, false, true))
        assertFalse("not past sign-in", LifecycleGate.shouldShowNotice(true, S, false, false))
        assertFalse("already dealt with", LifecycleGate.shouldShowNotice(true, S, true, true))
        assertFalse("already chose on", LifecycleGate.shouldShowNotice(true, ON, false, true))
        assertFalse("already chose off", LifecycleGate.shouldShowNotice(true, OFF, false, true))
    }

    @Test fun `consent state round trips through its stored number`() {
        for (s in ConsentState.values()) assertEquals(s, ConsentState.of(s.stored))
        assertEquals(ConsentState.UNSET, ConsentState.of(99))
    }
}
