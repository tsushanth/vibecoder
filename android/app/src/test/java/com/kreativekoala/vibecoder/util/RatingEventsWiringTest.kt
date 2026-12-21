package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The review card's events reach analytics, and the listener is set before RatingKit starts. */
class RatingEventsWiringTest {
    @Test fun ratingEventsGoToFirebaseBeforeInit() {
        val app = File("src/main/java/com/kreativekoala/vibecoder/VibeBuildApplication.kt").readText()
        val listener = app.indexOf("RatingKit.setEventListener { FirebaseAnalyticsHelper.logRating(")
        assertTrue("listener missing", listener >= 0)
        assertTrue("listener must be set before init", listener < app.indexOf("RatingKit.init("))
    }
}
