package com.kreativekoala.vibecoder.util

import com.kreativekoala.enjoy.EnjoyPolicy
import com.kreativekoala.enjoy.Feedback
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

    @Test fun shownOnlyFromTheCalmResultScreenEffect() {
        // The only caller is the effect that waits for the result screen (EnjoyMoment.ready + dwell), used by the two screens.
        assertEquals(setOf("EnjoyMomentEffect.kt"), filesContaining("EnjoyPrompt.onSuccess"))
        assertEquals(setOf("CreateScreen.kt", "ProjectDetailScreen.kt"), filesContaining("EnjoyMomentEffect(").minus("EnjoyMomentEffect.kt"))
        // Nothing else calls the module's show directly (not splash, onboarding, paywall, preview or a running build).
        assertEquals(emptySet<String>(), filesContaining("Enjoy.maybeShow"))
    }

    @Test fun neverFromSplashOnboardingOrPaywall() {
        src.walkTopDown().filter { it.extension == "kt" }
            .filter { f -> listOf("Splash", "Onboarding", "Paywall").any { f.path.contains(it) } }
            .forEach { assertFalse(it.name, it.readText().contains("EnjoyPrompt")) }
    }

    @Test fun theEffectShowsOnlyWhenReadyAfterTheDwell() {
        val text = File(src, "util/EnjoyMomentEffect.kt").readText()
        val ready = text.indexOf("if (!ready) return@LaunchedEffect")
        val dwell = text.indexOf("delay(EnjoyMoment.DWELL_MS)")
        val call = text.indexOf("EnjoyPrompt.onSuccess(it, moment.placement)")
        assertTrue(ready in 0 until dwell && dwell < call)
        assertTrue(text.contains("LaunchedEffect(ready, pending)")) // losing readiness during the dwell cancels it
        assertTrue(text.contains("isWindowFocused")) // a share sheet, chooser or dialog on top blocks it
    }

    /** Owner 2026-12-29: the export moment waits for the person to come back from the download/install handoff. */
    @Test fun exportWaitsForTheReturnFromTheHandoff() {
        val vm = File(src, "ui/apps/ProjectDetailViewModel.kt").readText()
        assertTrue(vm.contains("if (openInBrowser(link)) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_EXPORT, awaitingReturn = true)"))
        val screen = File(src, "ui/apps/ProjectDetailScreen.kt").readText()
        assertTrue(screen.contains("onResumed = { viewModel.onScreenResumed() }"))
        assertTrue(screen.contains("uiState.isExportingApk"))
        assertFalse(screen.contains("wasExportingApk")) // the old "fires as the export ends" trigger
    }

    @Test fun placementsAreValidIds() {
        val all = listOf(EnjoyPrompt.PLACEMENT_AFTER_BUILD, EnjoyPrompt.PLACEMENT_AFTER_EXPORT, EnjoyPrompt.PLACEMENT_AFTER_CHANGE, EnjoyPrompt.PLACEMENT_AFTER_PUBLISH)
        for (p in all) {
            assertTrue(p, Regex("[a-z0-9_]{1,40}").matches(p))
            assertTrue(p, Regex("[a-z0-9_]{1,40}").matches(EnjoyPrompt.actionId(p)))
        }
        assertEquals(4, all.map { EnjoyPrompt.actionId(it) }.toSet().size)
    }

    /** Owner rule: "Enjoying?" after any finished action. A finished change and a publish count on both screens that do them. */
    @Test fun changeAndPublishAreSuccessMomentsOnBothScreens() {
        for (vm in listOf("ui/create/CreateViewModel.kt", "ui/apps/ProjectDetailViewModel.kt")) {
            val text = File(src, vm).readText()
            assertTrue(vm, text.contains("noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_CHANGE)"))
            assertTrue(vm, text.contains("noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_PUBLISH)"))
        }
        // never while a change is running, on both screens
        for (screen in listOf("ui/create/CreateScreen.kt", "ui/apps/ProjectDetailScreen.kt")) {
            val text = File(src, screen).readText()
            assertTrue(screen, Regex("busy = [^\\n]*uiState.isTweaking").containsMatchIn(text))
            assertTrue(screen, text.contains("pending = uiState.pendingEnjoy"))
        }
    }

    /** Each success records Enjoy, then the review ask, then the question; the library owns eligibility. */
    @Test fun eachSuccessRecordsThenReviewThenQuestionAndNoOverride() {
        val glue = File(src, "util/EnjoyPrompt.kt").readText()
        val record = glue.indexOf("Enjoy.recordSuccess(activity,")
        val review = glue.indexOf("RatingKit.trackAction(activity)")
        val show = glue.indexOf("Enjoy.maybeShow(activity, placement)")
        assertTrue(record in 0 until review && review < show)
        val app = File(src, "VibeBuildApplication.kt").readText()
        for (k in listOf("minSuccesses", "minDistinctDays", "totalSuccesses")) assertFalse(k, app.contains("$k ="))
    }

    /** Owner 2026-12-26: after a Yes the question may come back after 3 days (was 14); No stays 3; session limits unchanged. */
    @Test fun yesWaitsThreeDaysNoWaitsThreeDaysSessionRulesKept() {
        val cfg = EnjoyPrompt.config("VibeBuild")
        assertEquals(3, cfg.yesWaitDays)
        assertEquals(3, cfg.noWaitDays)
        assertEquals(0, cfg.dismissWaitDays)
        assertEquals(1, cfg.minSuccesses)
        val rules = EnjoyPolicy.Rules(minSuccesses = cfg.minSuccesses, yesWaitDays = cfg.yesWaitDays, noWaitDays = cfg.noWaitDays, dismissWaitDays = cfg.dismissWaitDays)
        val day = 20_000L
        val fresh = EnjoyPolicy.Session()
        for (answer in listOf(Feedback.YES, Feedback.NO)) {
            val s = EnjoyPolicy.State(successes = 5, lastAnswer = answer, lastAnswerDay = day)
            assertTrue(answer, EnjoyPolicy.decide(s, fresh, day + 2, rules) is EnjoyPolicy.Decision.Wait)
            assertEquals(answer, EnjoyPolicy.Decision.Show, EnjoyPolicy.decide(s, fresh, day + 3, rules))
            assertEquals(answer, EnjoyPolicy.Decision.Show, EnjoyPolicy.decide(s, fresh, day + 14, rules))
            // still at most once per session, never with the review ask or the WhatsNew card
            assertEquals(EnjoyPolicy.Decision.Wait(EnjoyPolicy.SHOWN_THIS_SESSION), EnjoyPolicy.decide(s, fresh.copy(shownThisProcess = true), day + 3, rules))
            assertEquals(EnjoyPolicy.Decision.Wait(EnjoyPolicy.RATING_ASKED), EnjoyPolicy.decide(s, fresh.copy(ratingAsked = true), day + 3, rules))
            assertEquals(EnjoyPolicy.Decision.Wait(EnjoyPolicy.OTHER_PROMPT), EnjoyPolicy.decide(s, fresh.copy(otherPromptShown = true), day + 3, rules))
        }
        assertTrue(File(src, "VibeBuildApplication.kt").readText().contains("Enjoy.init(this, com.kreativekoala.vibecoder.util.EnjoyPrompt.config("))
    }
}
