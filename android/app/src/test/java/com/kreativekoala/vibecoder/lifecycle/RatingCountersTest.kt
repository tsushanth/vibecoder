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

    @Test fun flowTimeBuckets() {
        val cases = mapOf(0L to "lt300", 299L to "lt300", 300L to "300_700", 699L to "300_700", 700L to "700_1000", 999L to "700_1000",
            1_000L to "1_2s", 1_999L to "1_2s", 2_000L to "2_3s", 2_999L to "2_3s", 3_000L to "3_5s", 4_999L to "3_5s",
            5_000L to "5_10s", 9_999L to "5_10s", 10_000L to "gt10s", 60_000L to "gt10s")
        for ((ms, b) in cases) assertEquals("$ms", b, RatingCounters.flowBucket(ms))
    }

    @Test fun finishedFlowAlsoCountsItsTimeBucket() {
        assertEquals(listOf("rating_card" to "ignored", "rating_flow_ms_2_3s" to "shown"),
            RatingCounters.countersFor(RatingEvent.FlowResult(Source.TRACK_ACTION, 2_400, false)))
        assertEquals(listOf("rating_ask" to "shown"), RatingCounters.countersFor(RatingEvent.AskAttempted(Source.TRACK_ACTION, 1)))
        // Bucket triggers pass the server pattern, also with the robot and test tags.
        for (ms in listOf(0L, 400L, 800L, 1_500L, 2_500L, 4_000L, 7_000L, 20_000L)) {
            val t = RatingCounters.tag(RatingCounters.FLOW_MS_PREFIX + RatingCounters.flowBucket(ms), "emulator", true)
            assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
        }
    }

    @Test fun eachBlockReasonCountsOncePerSession() {
        val seen = mutableSetOf<RatingEvent.BlockReason>()
        val first: (RatingEvent.BlockReason) -> Boolean = { seen.add(it) }
        val retry = RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.RETRY_LATER)
        val err = RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.RECENT_ERROR)
        assertEquals(listOf("rating_blocked_retry_later" to "ignored"), RatingCounters.countersFor(retry, first))
        assertEquals(emptyList<Pair<String, String>>(), RatingCounters.countersFor(retry, first))
        assertEquals(listOf("rating_blocked_recent_error" to "ignored", "rating_err.unknown" to "ignored"), RatingCounters.countersFor(err, first))
        assertEquals(emptyList<Pair<String, String>>(), RatingCounters.countersFor(err, first))
        // Moments are never de-duplicated.
        val m = RatingEvent.MomentRecorded(Source.TRACK_ACTION, 3)
        assertEquals(listOf("rating_moment" to "shown"), RatingCounters.countersFor(m, first))
        assertEquals(listOf("rating_moment" to "shown"), RatingCounters.countersFor(m, first))
    }

    @Test fun aRecentErrorBlockAlsoCountsItsErrorCode() {
        // 2027-01-01: 34 rating_blocked_recent_error (Dec 28 to Jan 1) could not be tied to any failure. The total stays; a
        // rating_err.<code> counter goes out with it under the same once-per-session rule, so the split adds up to the total.
        val seen = mutableSetOf<RatingEvent.BlockReason>()
        val first: (RatingEvent.BlockReason) -> Boolean = { seen.add(it) }
        val err = RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.RECENT_ERROR)
        assertEquals(listOf("rating_blocked_recent_error" to "ignored", "rating_err.unknown" to "ignored"), RatingCounters.countersFor(err, first))
        assertEquals(emptyList<Pair<String, String>>(), RatingCounters.countersFor(err, first))
        // The code is RatingKit's error_code param on the block (RatingKit ErrorCause, already short snake case).
        assertEquals("rating_err.build_failed" to "ignored", RatingCounters.causeCounter(RatingEvent.BlockReason.RECENT_ERROR, "build_failed"))
        assertEquals("rating_err.unknown" to "ignored", RatingCounters.causeCounter(RatingEvent.BlockReason.RECENT_ERROR, null))
        assertEquals("rating_err.unknown" to "ignored", RatingCounters.causeCounter(RatingEvent.BlockReason.RECENT_ERROR, "bad code!"))
        assertNull(RatingCounters.causeCounter(RatingEvent.BlockReason.COOLDOWN, "build_failed"))
        assertEquals(listOf("rating_blocked_cooldown" to "ignored"), RatingCounters.countersFor(RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.COOLDOWN)))
        val t = RatingCounters.tag("rating_err." + "x".repeat(18), "model_maybe", true)
        assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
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
