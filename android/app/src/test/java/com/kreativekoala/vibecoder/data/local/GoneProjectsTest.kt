package com.kreativekoala.vibecoder.data.local

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GoneProjectsTest {
    @Test fun markedAppsStayMarked() {
        GoneProjects.clear()
        GoneProjects.mark("p1"); GoneProjects.mark("p1"); GoneProjects.mark("p2")
        assertTrue("p1" in GoneProjects)
        assertEquals(setOf("p1", "p2"), GoneProjects.ids.value)
        GoneProjects.clear()
    }

    @Test fun aChangeToADeletedAppLeavesOneMessageToShow() {
        GoneProjects.clear()
        assertEquals(false, GoneProjects.notice.value)
        GoneProjects.mark("p0")
        assertEquals("a list refresh alone says nothing", false, GoneProjects.notice.value)
        GoneProjects.markDeletedDuringChange("p1")
        assertTrue("p1" in GoneProjects)
        assertEquals(true, GoneProjects.notice.value)
        GoneProjects.noticeShown()
        assertEquals(false, GoneProjects.notice.value)
        GoneProjects.clear()
    }
}
