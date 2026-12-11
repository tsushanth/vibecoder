package com.kreativekoala.vibecoder.lifecycle

import com.kreativekoala.vibecoder.BuildConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LifecycleGateTest {
    private val url = "https://x.supabase.co/functions/v1/lifecycle"

    @Test fun `this build ships the feature inert`() {
        // A default build has an empty endpoint and key and the flag off. (A test build made with -PlifecycleDefault=true will fail this on purpose.)
        assertEquals("", BuildConfig.LIFECYCLE_BASE_URL)
        assertEquals("", BuildConfig.LIFECYCLE_APP_KEY)
        assertFalse(BuildConfig.LIFECYCLE_DEFAULT)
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

    @Test fun `active needs the person's Allow`() {
        assertTrue(LifecycleGate.active(true, ConsentState.GRANTED))
        assertFalse(LifecycleGate.active(true, ConsentState.UNSET))
        assertFalse(LifecycleGate.active(true, ConsentState.DECLINED))
        assertFalse(LifecycleGate.active(false, ConsentState.GRANTED))
    }

    @Test fun `the consent question is asked only while the feature is on, unanswered, and past sign-in`() {
        assertTrue(LifecycleGate.shouldAskConsent(true, ConsentState.UNSET, true))
        assertFalse("feature off: never asked", LifecycleGate.shouldAskConsent(false, ConsentState.UNSET, true))
        assertFalse("not past sign-in", LifecycleGate.shouldAskConsent(true, ConsentState.UNSET, false))
        assertFalse("already allowed", LifecycleGate.shouldAskConsent(true, ConsentState.GRANTED, true))
        assertFalse("declined is final until they use the Account switch", LifecycleGate.shouldAskConsent(true, ConsentState.DECLINED, true))
    }

    @Test fun `consent state round trips through its stored number`() {
        for (s in ConsentState.values()) assertEquals(s, ConsentState.of(s.stored))
        assertEquals(ConsentState.UNSET, ConsentState.of(99))
    }
}
