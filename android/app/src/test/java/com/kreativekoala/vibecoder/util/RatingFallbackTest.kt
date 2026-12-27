package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

class RatingFallbackTest {
    private val now = 1_800_000_000_000L
    private val day = TimeUnit.DAYS.toMillis(1)

    @Test fun offeredOnlyAfterPlaySkippedTheDialog() {
        assertTrue(RatingFallback.shouldOffer(likelyShown = false, robot = false, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(likelyShown = true, robot = false, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
    }

    @Test fun neverForRobotsAfterATapOrWhenSwitchedOff() {
        assertFalse(RatingFallback.shouldOffer(false, robot = true, tapped = false, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(false, robot = false, tapped = true, offers = 0, lastOfferAt = 0L, now = now))
        assertFalse(RatingFallback.shouldOffer(false, false, false, 0, 0L, now, enabled = false))
    }

    @Test fun atMostTwiceThirtyDaysApart() {
        assertFalse(RatingFallback.shouldOffer(false, false, false, offers = 1, lastOfferAt = now - 29 * day, now = now))
        assertTrue(RatingFallback.shouldOffer(false, false, false, offers = 1, lastOfferAt = now - 30 * day, now = now))
        assertFalse(RatingFallback.shouldOffer(false, false, false, offers = 2, lastOfferAt = now - 90 * day, now = now))
    }

    @Test fun wiredToRatingKitAndUsesTheApprovedSettingsText() {
        val app = File("src/main/java/com/kreativekoala/vibecoder/VibeBuildApplication.kt").readText()
        assertTrue(app.contains("RatingFallback.onRating(this, it)"))
        val main = File("src/main/java/com/kreativekoala/vibecoder/ui/main/MainScreen.kt").readText()
        val banner = main.substring(main.indexOf("RatingFallback.onTap"))
        assertTrue(banner.take(600).contains("R.string.account_settings_rate"))
        // Never read an "Enjoying?" answer: the fallback must not depend on how the person feels (Play: no review gating).
        assertFalse(File("src/main/java/com/kreativekoala/vibecoder/util/RatingFallback.kt").readText().contains("Enjoy."))
    }
}
