package com.kreativekoala.vibecoder.util

import com.kreativekoala.vibecoder.util.EnjoyMoment.Pending
import com.kreativekoala.vibecoder.util.EnjoyMoment.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Owner 2026-12-29: "Enjoying?" on the result screen after activation or any action; never mid-share, mid-handoff or mid-wait. */
class EnjoyMomentTest {
    private val build = Pending(EnjoyPrompt.PLACEMENT_AFTER_BUILD)
    private val change = Pending(EnjoyPrompt.PLACEMENT_AFTER_CHANGE)
    private val publish = Pending(EnjoyPrompt.PLACEMENT_AFTER_PUBLISH)
    private val export = Pending(EnjoyPrompt.PLACEMENT_AFTER_EXPORT, awaitingReturn = true)

    /** The preview of the finished app, in front and calm. */
    private val onPreview = Screen(resumed = true, focused = true, previewVisible = true, resultVisible = true, busy = false, dialogOpen = false)
    /** The finished build thread or the app's project page, in front and calm. */
    private val onResult = onPreview.copy(previewVisible = false)

    @Test fun nothingPendingNeverShows() {
        assertFalse(EnjoyMoment.ready(null, onPreview))
    }

    @Test fun activationShowsOnTheBuildsPreview() {
        assertTrue(EnjoyMoment.ready(build, onPreview))
    }

    @Test fun activationIsNotShownOverTheCompletionCardOrBlankComposer() {
        assertFalse(EnjoyMoment.ready(build, onResult))
        assertFalse(EnjoyMoment.ready(build, onResult.copy(resultVisible = false)))
    }

    @Test fun aChangeOrPublishShowsOnThePreviewOrItsResultScreen() {
        for (p in listOf(change, publish)) {
            assertTrue(p.placement, EnjoyMoment.ready(p, onPreview))
            assertTrue(p.placement, EnjoyMoment.ready(p, onResult))
            assertFalse(p.placement, EnjoyMoment.ready(p, onResult.copy(resultVisible = false)))
        }
    }

    @Test fun neverMidWait() {
        for (p in listOf(build, change, publish)) assertFalse(p.placement, EnjoyMoment.ready(p, onPreview.copy(busy = true)))
    }

    @Test fun neverUnderAShareSheetDialogOrWhileThePersonIsInAnotherApp() {
        for (p in listOf(build, change, publish)) {
            assertFalse("share sheet / chooser / sheet takes focus", EnjoyMoment.ready(p, onPreview.copy(focused = false)))
            assertFalse("app dialog open", EnjoyMoment.ready(p, onPreview.copy(dialogOpen = true)))
            assertFalse("paused: browser, installer, share target", EnjoyMoment.ready(p, onPreview.copy(resumed = false)))
        }
    }

    @Test fun exportWaitsForTheReturnFromTheDownloadAndInstallHandoff() {
        // As the export ends the app is handing the person to the browser: still in front for a moment, but not yet.
        assertFalse(EnjoyMoment.ready(export, onResult))
        // In the browser / installer.
        assertFalse(EnjoyMoment.ready(export, onResult.copy(resumed = false, focused = false)))
        // Back on the project page (ON_RESUME), nothing on top: now.
        val back = EnjoyMoment.onResumed(export)
        assertEquals(Pending(EnjoyPrompt.PLACEMENT_AFTER_EXPORT, awaitingReturn = false), back)
        assertTrue(EnjoyMoment.ready(back, onResult))
        // ...but still not under the error dialog or while another export runs.
        assertFalse(EnjoyMoment.ready(back, onResult.copy(dialogOpen = true)))
        assertFalse(EnjoyMoment.ready(back, onResult.copy(busy = true)))
    }

    @Test fun resumeWithNothingPendingStaysEmpty() {
        assertNull(EnjoyMoment.onResumed(null))
        assertEquals(change, EnjoyMoment.onResumed(change))
    }

    @Test fun dwellKeepsTheQuestionOutOfTransitions() {
        assertTrue(EnjoyMoment.DWELL_MS in 1_000L..5_000L)
    }
}
