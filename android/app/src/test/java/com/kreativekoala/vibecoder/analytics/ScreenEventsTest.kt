package com.kreativekoala.vibecoder.analytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ScreenEventsTest {
    @Test fun tabsMapToTheServerScreenNames() {
        assertEquals("apps", ScreenEvents.forTab(0))
        assertNull("Create is counted by the build events", ScreenEvents.forTab(1))
        assertEquals("browse", ScreenEvents.forTab(2))
        assertEquals("account", ScreenEvents.forTab(3))
        assertNull(ScreenEvents.forTab(4))
        assertNull(ScreenEvents.forTab(-1))
    }

    @Test fun sendBeforeInitIsANoOp() {
        ScreenEvents.send(ScreenEvents.BROWSE_APP) // no api yet: must not throw
    }
}
