package com.kreativekoala.vibecoder.lifecycle

import android.content.Context
import android.provider.Settings
import com.kreativekoala.ratingkit.RatingEvent
import com.kreativekoala.vibecoder.BuildConfig
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Play review card and "Enjoying VibeBuild?" events as id-free daily counters, so we can see whether the card is ever reached.
 * Same server and key as the install lifecycle (Supabase app_lifecycle.prompt_counters, app "vibebuild", family "pulse"): each
 * event adds 1 to a (day, family, trigger, event) row. Same wire shape and trigger names as GymLog #61 / SurfSense #76.
 * No install id, no version, no text. Debug builds send nothing; store robots, emulators and non-Play installs send with the trigger tagged ".robot" (RobotDevice).
 *
 * This is in addition to the Firebase/GA4 forwarding (FirebaseAnalyticsHelper.logRating / logEnjoyEvent), which stays.
 * It does not depend on the lifecycle consent switch because nothing here identifies a person or an install (the same as
 * GymLog and SurfSense). Fire and forget: a counter that cannot be sent (offline) is lost, so the counts are a floor.
 */
object RatingCounters {
    const val FAMILY = "pulse"

    /** (trigger, event) for a RatingKit event, or null when it is not counted. */
    fun forRating(event: RatingEvent): Pair<String, String>? = when (event) {
        is RatingEvent.AskAttempted -> "rating_ask" to "shown"
        is RatingEvent.FlowResult -> "rating_card" to if (event.likelyShown) "shown" else "ignored"
        is RatingEvent.FlowRequestFailed -> "rating_request_failed" to "shown"
        // Why a success did not lead to an ask (policy wait, host gate, no Activity): shows where the funnel stops before Play.
        is RatingEvent.Blocked -> "rating_blocked_" + event.reason.name.lowercase(Locale.US) to "ignored"
        is RatingEvent.MomentRecorded -> "rating_moment" to "shown"
        is RatingEvent.Eligible -> null
    }

    /**
     * How long launchReviewFlow took, as a fixed bucket (2026-12-29): the "likely shown" guess is a timing threshold, so the spread of
     * real timings tells whether Play really drew the card. Buckets: lt300, 300_700, 700_1000, 1_2s, 2_3s, 3_5s, 5_10s, gt10s.
     */
    fun flowBucket(elapsedMs: Long): String = when {
        elapsedMs < 300 -> "lt300"
        elapsedMs < 700 -> "300_700"
        elapsedMs < 1_000 -> "700_1000"
        elapsedMs < 2_000 -> "1_2s"
        elapsedMs < 3_000 -> "2_3s"
        elapsedMs < 5_000 -> "3_5s"
        elapsedMs < 10_000 -> "5_10s"
        else -> "gt10s"
    }

    const val FLOW_MS_PREFIX = "rating_flow_ms_"

    /**
     * Every counter one RatingKit event adds: [forRating], plus a "rating_flow_ms_<bucket>" counter for a finished flow. A Blocked
     * reason is counted once per app session ([firstBlockThisSession]): RatingKit re-checks its policy at every success moment, so
     * one install that keeps building while it waits out a quiet period or a retry date used to add one block per change (29 Dec:
     * 94 blocks from ~8 real installs, 96 moments). The counter now means "sessions that hit this wait". Firebase still gets every event.
     */
    fun countersFor(event: RatingEvent, firstBlockThisSession: (RatingEvent.BlockReason) -> Boolean = { true }): List<Pair<String, String>> {
        if (event is RatingEvent.Blocked && !firstBlockThisSession(event.reason)) return emptyList()
        val main = forRating(event) ?: return emptyList()
        if (event is RatingEvent.Blocked) causeCounter(event.reason, event.analyticsParams["error_code"])?.let { return listOf(main, it) }
        return if (event is RatingEvent.FlowResult) listOf(main, (FLOW_MS_PREFIX + flowBucket(event.elapsedMs)) to "shown") else listOf(main)
    }

    const val ERROR_CAUSE_PREFIX = "rating_err."
    private val ERROR_CODE = Regex("^[a-z0-9_]{1,18}$")

    /**
     * The split of rating_blocked_recent_error by cause (2027-01-01): "rating_err.<code>", sent with that total and under the same
     * once-per-session rule, so the split adds up to it. [errorCode] is RatingKit's `error_code` param on the block (RatingKit
     * ErrorCause: the code given to RatingKit.reportError or noted just before/after it); "unknown" when there is none. Null for
     * other reasons. Same prefix and code rule as RatingKit's Blocked.causeTrigger (read from the params so this builds against
     * any RatingKit checkout). 11 + 18 chars, plus at most 19 of robot/test tags, fits the server's 48.
     */
    fun causeCounter(reason: RatingEvent.BlockReason, errorCode: String?): Pair<String, String>? {
        if (reason != RatingEvent.BlockReason.RECENT_ERROR) return null
        return (ERROR_CAUSE_PREFIX + (errorCode?.takeIf { ERROR_CODE.matches(it) } ?: "unknown")) to "ignored"
    }

    /** Block reasons already counted in this process (one app session). */
    private val blocksCounted = java.util.Collections.synchronizedSet(mutableSetOf<RatingEvent.BlockReason>())

    /** (trigger, event) for a RatingKit-Android :enjoy event, or null when it is not counted. [params] carries `step` for enjoy_abandoned. */
    fun forEnjoy(name: String, params: Map<String, String> = emptyMap()): Pair<String, String>? = when (name) {
        "enjoy_prompt_shown" -> "enjoy" to "shown"
        "enjoy_yes" -> "enjoy_yes" to "answered"
        "enjoy_no" -> "enjoy_no" to "answered"
        "enjoy_dismissed" -> "enjoy" to "dismissed"
        "enjoy_skip" -> "enjoy_feedback" to "dismissed"
        "enjoy_feedback_sent" -> "enjoy_feedback_sent" to "answered"
        "enjoy_email_opened" -> "enjoy_email_opened" to "answered"
        "enjoy_abandoned" -> (if (params["step"] == "feedback") "enjoy_feedback" else "enjoy") to "ignored"
        else -> null
    }

    /** The POST {base}/v1/signal body for one counter bump (the server's "event" shape, as UserSignalKit's CounterEvent sends it). */
    fun body(counter: Pair<String, String>, nowMs: Long): String = JSONObject()
        .put("type", "event").put("app", HeartbeatPayload.APP).put("form", FAMILY)
        .put("trigger", counter.first).put("event", counter.second).put("day", utcDay(nowMs)).put("n", 1)
        .toString()

    /** Robot tag first (RobotDevice), then ".prtest" for our own test builds. */
    fun tag(trigger: String, robot: String?, prtest: Boolean): String =
        com.kreativekoala.ratingkit.RobotDevice.tagTrigger(trigger, robot) + if (prtest) ".prtest" else ""

    fun utcDay(nowMs: Long): String =
        SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(nowMs))

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "rating-counters").apply { isDaemon = true } }
    @Volatile private var enabled = false
    /** Why this install looks like a store robot or a non-Play install (RatingKit RobotDevice), or null. Robots are tagged, not dropped. */
    @Volatile private var robot: String? = null
    /** Our own phone-test build (package renamed to *.prtest): its counters get a ".prtest" suffix so they never count as people. */
    @Volatile private var prtest = false

    /** Call once from Application.onCreate, before RatingKit.init. */
    fun init(context: Context) {
        robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(context) } catch (_: Throwable) { null }
        prtest = context.packageName.endsWith(".prtest")
        enabled = !BuildConfig.DEBUG && LifecycleSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY).configured
    }

    fun onRating(event: RatingEvent) { countersFor(event) { blocksCounted.add(it) }.forEach { send(it) } }

    fun onEnjoy(name: String, params: Map<String, String> = emptyMap()) { forEnjoy(name, params)?.let { send(it) } }

    /** Any other rating-path counter (e.g. the store-page fallback, util/RatingFallback). [event]: shown, answered, dismissed or ignored. */
    fun count(trigger: String, event: String) { send(trigger to event) }

    private fun isTestLab(context: Context): Boolean = try {
        Settings.System.getString(context.contentResolver, "firebase.test.lab") == "true"
    } catch (_: Throwable) {
        false
    }

    private fun send(counter: Pair<String, String>) {
        if (!enabled) return
        val body = body(tag(counter.first, robot, prtest) to counter.second, System.currentTimeMillis())
        try {
            io.execute {
                try { LifecycleSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY).post(LifecycleSender.SIGNAL, body) } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {
        }
    }
}
