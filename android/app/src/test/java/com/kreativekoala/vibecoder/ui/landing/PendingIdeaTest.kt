package com.kreativekoala.vibecoder.ui.landing

import com.kreativekoala.vibecoder.ui.create.PromptLimit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PendingIdeaTest {
    private class MemStore : PendingIdea.Store {
        var v: Pair<String, Long>? = null
        override fun read() = v
        override fun write(text: String, savedAtMs: Long) { v = text to savedAtMs }
        override fun clear() { v = null }
    }

    @Test fun keptIdeaIsTakenOnce() {
        val p = PendingIdea(MemStore())
        p.save("  A habit tracker with streaks  ", 1_000)
        assertTrue(p.has(2_000))
        assertEquals("A habit tracker with streaks", p.take(2_000))
        assertNull(p.take(3_000))
    }

    @Test fun blankClearsWhatWasKept() {
        val store = MemStore()
        val p = PendingIdea(store)
        p.save("a quiz app", 1_000)
        p.save("   ", 2_000) // came back to the landing screen and emptied the box
        assertNull(store.v)
        assertFalse(p.has(3_000))
    }

    @Test fun oldIdeasAreDroppedNotBuilt() {
        val store = MemStore()
        val p = PendingIdea(store)
        p.save("a quiz app", 0)
        assertNull(p.take(PendingIdea.MAX_AGE_MS + 1))
        assertNull(store.v)
    }

    @Test fun ideaFromTheFutureIsIgnored() {
        val p = PendingIdea(MemStore())
        p.save("a quiz app", 10L * 60 * 60 * 1000)
        assertNull(p.peek(0))
    }

    @Test fun longTextIsCutToTheServerLimit() {
        val p = PendingIdea(MemStore())
        p.save("x".repeat(PromptLimit.MAX_CHARS + 50), 0)
        assertEquals(PromptLimit.MAX_CHARS, p.take(1)!!.length)
    }

    @Test fun exampleCardIdeaUsesItsOwnWords() {
        assertEquals("Memory Game: Fun card-matching game with animations", LandingExamples.idea(" Memory Game ", "Fun card-matching game with animations"))
    }
}
