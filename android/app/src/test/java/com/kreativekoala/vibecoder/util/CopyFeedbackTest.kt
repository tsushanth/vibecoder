package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CopyFeedbackTest {
    @Test fun toastOnAndroid12AndOlder() {
        assertTrue(CopyFeedback.needsToast(32))
        assertTrue(CopyFeedback.needsToast(26))
    }

    @Test fun noToastOnAndroid13AndNewer() {
        assertFalse(CopyFeedback.needsToast(33))
        assertFalse(CopyFeedback.needsToast(35))
    }
}
