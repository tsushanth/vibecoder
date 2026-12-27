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
}
