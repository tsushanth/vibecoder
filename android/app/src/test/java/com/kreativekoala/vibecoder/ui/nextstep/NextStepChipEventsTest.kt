package com.kreativekoala.vibecoder.ui.nextstep

import com.kreativekoala.vibecoder.data.model.NextStepEventRequest
import com.kreativekoala.vibecoder.data.model.SuccessResponse
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.ui.create.TweakTurn
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class NextStepChipEventsTest {
    private val api = mockk<VibeBuildApi>()
    private val sent = ArrayList<NextStepEventRequest>()
    private lateinit var originalScope: CoroutineScope

    @Before fun setUp() {
        originalScope = NextStepEvents.scope
        NextStepEvents.scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        NextStepEvents.resetForTest()
        sent.clear()
        coEvery { api.nextStepEvent(any()) } answers { sent += firstArg<NextStepEventRequest>(); SuccessResponse(true) }
        NextStepEvents.init(api)
    }

    @After fun tearDown() {
        NextStepEvents.scope = originalScope
        NextStepEvents.resetForTest()
    }

    @Test fun theViaOfAChipIsItsOwnValueNotTheOldSuggestion() {
        assertEquals("next_step_chip", NextStep.VIA_CHIP)
        assertEquals("suggestion", NextStep.VIA_SUGGESTION)
    }

    @Test fun shownIsSentOncePerSetAndKey() {
        NextStepEvents.suggestShown("p1:build", 3)
        NextStepEvents.suggestShown("p1:build", 3) // a recomposition
        NextStepEvents.suggestShown("p1:turn0:100", 2)
        NextStepEvents.suggestShown("p2:build", 1)
        assertEquals(3, sent.size)
        assertEquals(NextStepEventRequest(action = "suggest_shown", via = "next_step_chip", count = 3), sent[0])
        assertEquals(2, sent[1].count)
        assertEquals(1, sent[2].count)
        assertTrue(sent.all { it.slot == null && it.idea == null })
    }

    @Test fun anEmptyOrTooLargeSetIsNeverReported() {
        NextStepEvents.suggestShown("a", 0)
        NextStepEvents.suggestShown("b", 4)
        assertTrue(sent.isEmpty())
    }

    @Test fun tappedCarriesTheSlotAndTheIdOnly() {
        NextStepEvents.suggestTapped(1, "chart")
        assertEquals(listOf(NextStepEventRequest(action = "suggest_tapped", via = "next_step_chip", slot = 1, idea = "chart")), sent)
    }

    @Test fun aFailingServerIsSilent() {
        coEvery { api.nextStepEvent(any()) } throws RuntimeException("offline")
        NextStepEvents.suggestShown("x", 2)
        NextStepEvents.suggestTapped(0, "faq")
        coVerify(exactly = 2) { api.nextStepEvent(any()) }
    }

    @Test fun aTurnWithoutSuggestionsIsAsItWas() {
        assertTrue(TweakTurn("make it blue", done = true).nextSteps.isEmpty())
    }
}
