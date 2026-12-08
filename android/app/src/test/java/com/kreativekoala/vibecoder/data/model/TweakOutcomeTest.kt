package com.kreativekoala.vibecoder.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class TweakOutcomeTest {
    @Test
    fun `each outcome has its own id and equal content stays equal`() {
        val a = TweakOutcome(reply = "x")
        val b = TweakOutcome(reply = "x")
        assertEquals(a, b)
        assertNotEquals(a.id, b.id)
    }

    @Test
    fun `the id is stable for one outcome`() {
        val a = TweakOutcome(notes = BuildNotes(changed = "c"))
        assertEquals(a.id, a.id)
    }
}
