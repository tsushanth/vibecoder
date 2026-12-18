package com.kreativekoala.vibecoder.ui.nextstep

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NextStepLinkTest {
    @After fun clear() { NextStepLink.take("a"); NextStepLink.take("b") }

    @Test fun a_tap_is_taken_once_by_its_own_app() {
        NextStepLink.offer(NextStepLinkTap("a", "tok"))
        assertNull(NextStepLink.take("b"))
        assertEquals(NextStepLinkTap("a", "tok"), NextStepLink.take("a"))
        assertNull(NextStepLink.take("a"))
    }
}
