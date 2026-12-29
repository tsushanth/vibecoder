package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

class RatingFallbackTest {
    private val now = 1_800_000_000_000L
    private val day = TimeUnit.DAYS.toMillis(1)

    private val dialog = now - 3 * day

    @Test fun offeredThreeDaysAfterAnyReviewDialog() {
        assertTrue(RatingFallback.shouldOffer(dialogAt = dialog, robot = false, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(dialogAt = now - 3 * day + 1, robot = false, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(dialogAt = now - day, robot = false, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
        // No review dialog yet: never.
        assertFalse(RatingFallback.shouldOffer(dialogAt = 0L, robot = false, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
    }

    @Test fun likelyShownNoLongerMatters() {
        // The rule has no likelyShown input at all: a dialog that looked shown and one Play skipped both start the same 3-day wait.
        val params = RatingFallback::class.java.methods.first { it.name == "shouldOffer" }.parameterCount
        assertEquals(8, params)
        assertTrue(File("src/main/java/com/kreativekoala/vibecoder/util/RatingFallback.kt").readText().contains("is RatingEvent.FlowResult"))
    }

    @Test fun earliestWaitingDialogIsKept() {
        assertEquals(now, RatingFallback.dialogAtAfterFlow(0L, now))
        assertEquals(dialog, RatingFallback.dialogAtAfterFlow(dialog, now))
    }

    @Test fun neverInASessionThatAskedForAReview() {
        assertFalse(RatingFallback.shouldOffer(dialog, false, false, 0, 0L, now, askedThisSession = true))
    }

    @Test fun neverForRobotsAfterATapOrWhenSwitchedOff() {
        assertFalse(RatingFallback.shouldOffer(dialog, robot = true, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(dialog, robot = false, tapped = true, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(dialog, false, false, 0, 0L, now, enabled = false))
    }

    @Test fun atMostTwiceThirtyDaysApart() {
        assertFalse(RatingFallback.shouldOffer(dialog, false, false, offers = 1, lastOfferAt = now - 29 * day, now = now))
        assertTrue(RatingFallback.shouldOffer(dialog, false, false, offers = 1, lastOfferAt = now - 30 * day, now = now))
        assertFalse(RatingFallback.shouldOffer(dialog, false, false, offers = 2, lastOfferAt = now - 90 * day, now = now))
        assertEquals(2, RatingFallback.MAX_OFFERS)
        assertEquals(30L, RatingFallback.GAP_DAYS)
        assertEquals(3L, RatingFallback.DELAY_DAYS)
    }

    @Test fun checkedOnTheMainScreenAndStillSwitchable() {
        val main = File("src/main/java/com/kreativekoala/vibecoder/ui/main/MainScreen.kt").readText()
        assertTrue(main.contains("RatingFallback.check(context)"))
        assertTrue(File("build.gradle.kts").readText().contains("RATING_STORE_FALLBACK"))
        assertTrue(File("src/main/java/com/kreativekoala/vibecoder/util/RatingFallback.kt").readText().contains("BuildConfig.RATING_STORE_FALLBACK"))
    }

    @Test fun wiredToRatingKitAndUsesTheApprovedSettingsText() {
        val app = File("src/main/java/com/kreativekoala/vibecoder/VibeBuildApplication.kt").readText()
        assertTrue(app.contains("RatingFallback.onRating(this, it)"))
        val main = File("src/main/java/com/kreativekoala/vibecoder/ui/main/MainScreen.kt").readText()
        val banner = main.substring(main.indexOf("RatingFallback.onTap"))
        assertTrue(banner.take(600).contains("R.string.account_settings_rate"))
        // Never read an "Enjoying?" answer: the fallback must not depend on how the person feels (Play: no review gating).
        val src = File("src/main/java/com/kreativekoala/vibecoder/util/RatingFallback.kt").readText()
        assertFalse(src.contains("Enjoy.") || src.contains("com.kreativekoala.enjoy"))
    }
}
