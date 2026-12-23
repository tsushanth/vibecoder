package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class EnjoyPromptTest {
    private val src = File("src/main/java/com/kreativekoala/vibecoder")

    private fun filesContaining(text: String) = src.walkTopDown()
        .filter { it.extension == "kt" && it.name != "EnjoyPrompt.kt" && it.readText().contains(text) }
        .map { it.name }.toSet()

    @Test fun shownOnlyFromTheTwoCalmSuccessMoments() {
        assertEquals(setOf("CreateScreen.kt", "ProjectDetailScreen.kt"), filesContaining("EnjoyPrompt.onSuccess"))
        // Nothing else calls the module's show directly (not splash, onboarding, paywall, preview or a running build).
        assertEquals(emptySet<String>(), filesContaining("Enjoy.maybeShow"))
    }

    @Test fun neverFromSplashOnboardingOrPaywall() {
        src.walkTopDown().filter { it.extension == "kt" }
            .filter { f -> listOf("Splash", "Onboarding", "Paywall").any { f.path.contains(it) } }
            .forEach { assertFalse(it.name, it.readText().contains("EnjoyPrompt")) }
    }

    @Test fun createScreenShowsOnlyAfterTheFinishedBuildMoment() {
        val text = File(src, "ui/create/CreateScreen.kt").readText()
        val call = text.indexOf("EnjoyPrompt.onSuccess")
        val gate = text.lastIndexOf("if (uiState.showRatingPrompt)", call)
        assertTrue("EnjoyPrompt must sit inside the showRatingPrompt effect", gate in 0 until call && call - gate < 300)
    }

    @Test fun placementsAreValidIds() {
        for (p in listOf(EnjoyPrompt.PLACEMENT_AFTER_BUILD, EnjoyPrompt.PLACEMENT_AFTER_EXPORT)) {
            assertTrue(p, Regex("[a-z0-9_]{1,40}").matches(p))
        }
    }

    /** Each success records Enjoy, then the review ask, then the question; the library owns eligibility. */
    @Test fun eachSuccessRecordsThenReviewThenQuestionAndNoOverride() {
        val glue = File(src, "util/EnjoyPrompt.kt").readText()
        val record = glue.indexOf("Enjoy.recordSuccess(activity)")
        val review = glue.indexOf("RatingKit.trackAction(activity)")
        val show = glue.indexOf("Enjoy.maybeShow(activity, placement)")
        assertTrue(record in 0 until review && review < show)
        val app = File(src, "VibeBuildApplication.kt").readText()
        for (k in listOf("minSuccesses", "minDistinctDays", "totalSuccesses")) assertFalse(k, app.contains("$k ="))
    }
}
