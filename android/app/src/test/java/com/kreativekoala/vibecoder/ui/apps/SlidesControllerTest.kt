package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.repository.SlidesApi
import com.kreativekoala.vibecoder.data.repository.SlidesFormat
import com.kreativekoala.vibecoder.data.repository.SlidesResult
import com.kreativekoala.vibecoder.ui.apps.slides.SlidesController
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.TestScope
import org.junit.Assert.*
import org.junit.Test
import java.io.OutputStream

@OptIn(ExperimentalCoroutinesApi::class)
class SlidesControllerTest {
    private class Fake(var deck: Boolean?, var result: SlidesResult = SlidesResult.OK) : SlidesApi {
        var asked = 0
        override suspend fun isDeck(projectId: String): Boolean? { asked++; return deck }
        override suspend fun download(projectId: String, format: SlidesFormat, out: OutputStream) = result
    }

    private val scope = TestScope(UnconfinedTestDispatcher())

    @Test fun hidden_while_the_server_does_not_offer_slides() {
        val api = Fake(deck = true)
        val c = SlidesController(api, scope) { false }
        c.bind("p")
        assertFalse(c.state.value.isDeck)
        assertEquals(0, api.asked) // not even asked
    }

    @Test fun shown_for_a_deck_only() {
        assertTrue(SlidesController(Fake(true), scope) { true }.also { it.bind("p") }.state.value.isDeck)
        assertFalse(SlidesController(Fake(false), scope) { true }.also { it.bind("p") }.state.value.isDeck)
        assertFalse(SlidesController(Fake(null), scope) { true }.also { it.bind("p") }.state.value.isDeck)
    }

    @Test fun download_results() {
        val api = Fake(true, SlidesResult.PDF_FAILED)
        val c = SlidesController(api, scope) { true }
        c.download("p", SlidesFormat.PDF) { java.io.ByteArrayOutputStream() }
        assertEquals(SlidesResult.PDF_FAILED, c.state.value.result)
        assertNull(c.state.value.saving)
        api.result = SlidesResult.OK
        c.download("p", SlidesFormat.PPTX) { java.io.ByteArrayOutputStream() }
        assertEquals(SlidesResult.OK, c.state.value.result)
        c.download("p", SlidesFormat.PPTX) { null } // the picked file could not be opened
        assertEquals(SlidesResult.FAILED, c.state.value.result)
    }
}
