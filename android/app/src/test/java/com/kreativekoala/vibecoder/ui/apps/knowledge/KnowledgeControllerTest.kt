package com.kreativekoala.vibecoder.ui.apps.knowledge

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class KnowledgeControllerTest {
    @Test fun loadsEditsAndSavesOnlyWhenChanged() = runTest {
        val saves = mutableListOf<String>()
        val c = KnowledgeController(TestScope(testScheduler),
            read = { KnowledgeResult.Ok("Use British spelling.") },
            save = { _, t -> saves += t; KnowledgeResult.Ok(t.trim()) })
        c.bind("p1"); advanceUntilIdle()
        assertTrue(c.state.value.visible); assertTrue(c.state.value.loaded)
        assertEquals("Use British spelling.", c.state.value.draft)
        c.submit(); advanceUntilIdle()
        assertTrue("unchanged text is not sent", saves.isEmpty())
        c.edit("Use British spelling. Keep it green.  "); c.submit(); advanceUntilIdle()
        assertEquals(listOf("Use British spelling. Keep it green.  "), saves)
        assertEquals("Use British spelling. Keep it green.", c.state.value.saved)
        assertTrue(c.state.value.justSaved); assertFalse(c.state.value.changed)
    }

    @Test fun hiddenWhenTheServerDoesNotOfferIt() = runTest {
        val c = KnowledgeController(TestScope(testScheduler), read = { KnowledgeResult.Hidden }, save = { _, _ -> KnowledgeResult.Hidden })
        c.bind("p1"); advanceUntilIdle()
        assertFalse(c.state.value.visible)
    }

    @Test fun refusalsKeepTheDraftAndShowTheReason() = runTest {
        val c = KnowledgeController(TestScope(testScheduler), read = { KnowledgeResult.Ok("") }, save = { _, _ -> KnowledgeResult.Failed(KnowledgeError.URL) })
        c.bind("p1"); advanceUntilIdle()
        c.edit("see http://x.test"); c.submit(); advanceUntilIdle()
        assertEquals(KnowledgeError.URL, c.state.value.error)
        assertEquals("see http://x.test", c.state.value.draft)
        c.edit("x".repeat(KNOWLEDGE_MAX + 10))
        assertEquals(KNOWLEDGE_MAX, c.state.value.draft.length)
        assertNull(c.state.value.error)
    }

    @Test fun serverCodesMapToReasons() {
        assertEquals(KnowledgeError.SIGN_IN, knowledgeError(401, null))
        assertEquals(KnowledgeError.SECRET, knowledgeError(400, "knowledge_secret"))
        assertEquals(KnowledgeError.TOO_LONG, knowledgeError(400, "knowledge_too_long"))
        assertEquals(KnowledgeError.OTHER, knowledgeError(503, null))
    }
}
