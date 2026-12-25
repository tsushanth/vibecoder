package com.kreativekoala.vibecoder.service

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushTokenPolicyTest {
    @Test fun resendsOnlyWhenTheSwitchChanged() {
        assertTrue(PushTokenPolicy.shouldResend(sentEnabled = false, enabledNow = true))
        assertTrue(PushTokenPolicy.shouldResend(sentEnabled = true, enabledNow = false))
        assertFalse(PushTokenPolicy.shouldResend(sentEnabled = true, enabledNow = true))
        assertFalse(PushTokenPolicy.shouldResend(sentEnabled = false, enabledNow = false))
    }
}
