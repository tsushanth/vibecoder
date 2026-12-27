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

    @Test fun previewFailuresCarryOnlyAKnownKind() {
        assertEquals("network", ScreenEvents.request(ScreenEvents.PREVIEW_LOAD_FAILED, failKind = "network")?.failKind)
        val odd = ScreenEvents.request(ScreenEvents.PREVIEW_LOAD_FAILED, failKind = "net::ERR_NAME_NOT_RESOLVED https://x")
        assertEquals(ScreenEvents.PREVIEW_LOAD_FAILED, odd?.screen)
        assertNull(odd?.failKind)
        assertNull(ScreenEvents.request(ScreenEvents.PREVIEW_LOADED, failKind = "network")?.failKind)
    }

    @Test fun accountActionsAreAClosedList() {
        assertEquals("sign_out", ScreenEvents.request(ScreenEvents.ACCOUNT_ACTION, action = ScreenEvents.ACTION_SIGN_OUT)?.action)
        assertNull("off the list: nothing is sent", ScreenEvents.request(ScreenEvents.ACCOUNT_ACTION, action = "something"))
        assertNull(ScreenEvents.request(ScreenEvents.ACCOUNT_ACTION))
        assertEquals(setOf("manage_plan", "language", "telegram", "feedback", "rate", "sign_out"), ScreenEvents.ACCOUNT_ACTIONS)
    }
}
