package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Test

class ReadyNoticeTest {
    @Test fun titleWins() = assertEquals("Todo", ReadyNotice.appName("  Todo ", "a prompt"))
    @Test fun promptWhenNoTitle() = assertEquals("make a timer app", ReadyNotice.appName(" ", "make  a\ntimer app"))
    @Test fun emptyWhenNothing() = assertEquals("", ReadyNotice.appName(null, null))
    @Test fun shortenedLikeServer() {
        val n = ReadyNotice.appName(null, "a".repeat(60))
        assertEquals(40, n.length)
        assertEquals('\u2026', n.last())
    }
}
