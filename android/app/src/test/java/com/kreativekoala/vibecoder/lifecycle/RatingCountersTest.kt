package com.kreativekoala.vibecoder.lifecycle

import com.kreativekoala.ratingkit.RatingEvent
import com.kreativekoala.ratingkit.RatingEvent.Source
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class RatingCountersTest {
    @Test fun reviewCardEventsBecomeCounters() {
        assertEquals("rating_ask" to "shown", RatingCounters.forRating(RatingEvent.AskAttempted(Source.TRACK_ACTION, 1)))
        assertEquals("rating_card" to "shown", RatingCounters.forRating(RatingEvent.FlowResult(Source.TRACK_ACTION, 1500, true)))
        assertEquals("rating_card" to "ignored", RatingCounters.forRating(RatingEvent.FlowResult(Source.TRACK_ACTION, 80, false)))
        assertEquals("rating_request_failed" to "shown", RatingCounters.forRating(RatingEvent.FlowRequestFailed(Source.TRACK_ACTION)))
        assertEquals("rating_moment" to "shown", RatingCounters.forRating(RatingEvent.MomentRecorded(Source.TRACK_ACTION, 2)))
        assertNull(RatingCounters.forRating(RatingEvent.Eligible(Source.TRACK_ACTION)))
        assertEquals("rating_blocked_too_early" to "ignored", RatingCounters.forRating(RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.TOO_EARLY)))
        assertEquals("rating_blocked_ask_gate" to "ignored", RatingCounters.forRating(RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.ASK_GATE)))
    }

    @Test fun enjoyAnswersBecomeCounters() {
        assertEquals("enjoy" to "shown", RatingCounters.forEnjoy("enjoy_prompt_shown"))
        assertEquals("enjoy_yes" to "answered", RatingCounters.forEnjoy("enjoy_yes"))
        assertEquals("enjoy_no" to "answered", RatingCounters.forEnjoy("enjoy_no"))
        assertEquals("enjoy" to "dismissed", RatingCounters.forEnjoy("enjoy_dismissed"))
    }

    @Test fun triggersPassTheServerPattern() {
        val triggers = listOf(
            RatingEvent.AskAttempted(Source.TRACK_ACTION, 1), RatingEvent.FlowRequestFailed(Source.TRACK_ACTION),
            RatingEvent.FlowResult(Source.TRACK_ACTION, 1, true), RatingEvent.MomentRecorded(Source.TRACK_ACTION, 1),
        ).mapNotNull { RatingCounters.forRating(it)?.first } +
            listOf("enjoy_prompt_shown", "enjoy_yes", "enjoy_no").mapNotNull { RatingCounters.forEnjoy(it)?.first }
        val blocked = RatingEvent.BlockReason.values().map { RatingCounters.forRating(RatingEvent.Blocked(Source.TRACK_ACTION, it))!!.first }
        val all = triggers + blocked + blocked.map { "$it.robot" } +
            listOf(com.kreativekoala.vibecoder.util.RatingFallback.TRIGGER, com.kreativekoala.vibecoder.util.RatingFallback.TRIGGER_SETTINGS,
                com.kreativekoala.vibecoder.util.RatingFallback.TRIGGER + "_open_failed.robot")
        for (t in all) assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
    }

    @Test fun testBuildsAndRobotsAreTagged() {
        assertEquals("rating_ask", RatingCounters.tag("rating_ask", null, false))
        assertEquals("rating_ask.robot", RatingCounters.tag("rating_ask", "installer", false))
        assertEquals("rating_ask.prtest", RatingCounters.tag("rating_ask", null, true))
        assertEquals("rating_blocked_not_enough_moments.robot.prtest", RatingCounters.tag("rating_blocked_not_enough_moments", "installer", true))
    }

    @Test fun bodyIsTheIdFreeCounterShape() {
        // 2026-12-21T23:30:00Z: the day is the UTC date.
        val o = JSONObject(RatingCounters.body("rating_card" to "shown", 1_797_895_800_000L))
        assertEquals(setOf("type", "app", "form", "trigger", "event", "day", "n"), o.keys().asSequence().toSet())
        assertEquals("event", o.getString("type"))
        assertEquals("vibebuild", o.getString("app"))
        assertEquals("pulse", o.getString("form"))
        assertEquals("rating_card", o.getString("trigger"))
        assertEquals("shown", o.getString("event"))
        assertEquals("2026-12-21", o.getString("day"))
        assertEquals(1, o.getInt("n"))
        assertFalse(o.has("sig_id"))
    }

    @Test fun wiredInApplicationWithFirebaseKept() {
        val app = File("src/main/java/com/kreativekoala/vibecoder/VibeBuildApplication.kt").readText()
        val init = app.indexOf("RatingCounters.init(this)")
        assertTrue("init missing", init >= 0)
        assertTrue("init before RatingKit.init", init < app.indexOf("RatingKit.init("))
        assertTrue(app.contains("FirebaseAnalyticsHelper.logRating(it.analyticsName, it.analyticsParams); com.kreativekoala.vibecoder.lifecycle.RatingCounters.onRating(it)"))
        assertTrue(app.contains("FirebaseAnalyticsHelper.logEnjoyEvent(name, params)"))
        assertTrue(app.contains("RatingCounters.onEnjoy(name, params)"))
        // Enjoy keeps only the last listener: exactly one call site (Firebase + counters in the same listener).
        val sites = File("src/main/java").walkTopDown().filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .sumOf { f -> Regex("""Enjoy\.setEventListener\s*\{""").findAll(f.readText()).count() }
        assertEquals(1, sites)
    }

    @Test fun enjoyFeedbackStepAndAbandonedBecomeCounters() {
        assertEquals("enjoy_feedback" to "dismissed", RatingCounters.forEnjoy("enjoy_skip", mapOf("via" to "button")))
        assertEquals("enjoy_feedback" to "dismissed", RatingCounters.forEnjoy("enjoy_skip", mapOf("via" to "close")))
        assertEquals("enjoy_feedback_sent" to "answered", RatingCounters.forEnjoy("enjoy_feedback_sent", mapOf("has_text" to "true")))
        assertEquals("enjoy_email_opened" to "answered", RatingCounters.forEnjoy("enjoy_email_opened", mapOf("has_text" to "false")))
        assertEquals("enjoy" to "ignored", RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "question", "how" to "detached")))
        assertEquals("enjoy_feedback" to "ignored", RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "feedback", "how" to "process_ended")))
        assertEquals("enjoy" to "ignored", RatingCounters.forEnjoy("enjoy_abandoned"))
        assertNull(RatingCounters.forEnjoy("enjoy_something_new"))
        for (t in listOf("enjoy_feedback", "enjoy_feedback_sent", "enjoy_email_opened")) {
            assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
        }
    }
}
