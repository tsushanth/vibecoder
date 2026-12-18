package com.kreativekoala.vibecoder.lifecycle

import org.json.JSONArray
import org.json.JSONObject

/** The moments a question may be asked. Fixed vocabulary: the same ids are the `trigger` sent with an answer and the `last_error` codes. */
object Moment {
    const val BUILD_FAILED = "build_failed"
    const val BUILD_SLOW = "build_slow"
    const val PREVIEW_FAILED = "preview_failed"
    const val PUBLISH_FAILED = "publish_failed"
    const val RETURN = "return_after_inactivity"

    /** Days away before the "welcome back" question may appear on the next open. */
    const val RETURN_AFTER_DAYS = 14L

    val FAILURES = setOf(BUILD_FAILED, BUILD_SLOW, PREVIEW_FAILED, PUBLISH_FAILED)
    val ALL = FAILURES + RETURN
}

/** One question: single choice from fixed chips plus an optional note. [family] is the server's form family. */
data class PromptSpec(val trigger: String, val family: String, val chips: List<String>)

object PromptSpecs {
    /** The failure moments share one set of answers; the question text differs per moment (see the strings). */
    val FAILURE_CHIPS = listOf("broke", "slow", "wrong", "other")
    val RETURN_CHIPS = listOf("not_working", "forgot", "other_tool", "busy")

    fun of(trigger: String): PromptSpec? = when (trigger) {
        in Moment.FAILURES -> PromptSpec(trigger, "friction", FAILURE_CHIPS)
        Moment.RETURN -> PromptSpec(trigger, "return", RETURN_CHIPS)
        else -> null
    }
}

/** What the policy remembers between launches. Counters and days only; no text. */
data class PromptState(
    val lastPromptDay: Long = -1,
    val snoozeUntilDay: Long = -1,
    val neverAsk: Boolean = false,
    val total: Int = 0,
    val perTrigger: Map<String, Int> = emptyMap(),
    /** Answers and counters that could not be sent yet (offline). Each is a ready JSON body; oldest first. */
    val pending: List<Pending> = emptyList(),
) {
    data class Pending(val createdMs: Long, val body: String)

    fun toJson(): String = JSONObject()
        .put("last", lastPromptDay).put("snooze", snoozeUntilDay).put("never", neverAsk).put("total", total)
        .put("by", JSONObject(perTrigger))
        .put("pending", JSONArray().also { a -> pending.forEach { a.put(JSONObject().put("t", it.createdMs).put("b", it.body)) } })
        .toString()

    companion object {
        fun fromJson(s: String?): PromptState = try {
            if (s == null) PromptState() else {
                val o = JSONObject(s)
                val by = o.optJSONObject("by")
                val pend = o.optJSONArray("pending")
                PromptState(
                    lastPromptDay = o.optLong("last", -1), snoozeUntilDay = o.optLong("snooze", -1),
                    neverAsk = o.optBoolean("never"), total = o.optInt("total"),
                    perTrigger = by?.keys()?.asSequence()?.associateWith { by.optInt(it) } ?: emptyMap(),
                    pending = (0 until (pend?.length() ?: 0)).mapNotNull { i ->
                        pend?.optJSONObject(i)?.let { p -> p.optString("b").takeIf { it.isNotEmpty() }?.let { b -> Pending(p.optLong("t"), b) } }
                    },
                )
            }
        } catch (e: Exception) {
            PromptState()
        }
    }
}

/**
 * When a question may be asked. Rate limits, all enforced here (and the server has its own backstop of 5 answers per install per week):
 * only the listed moments; one question per app launch; at least [MIN_GAP_DAYS] days between questions; [SNOOZE_DAYS] days of quiet after
 * "Not now"; never again after "Don't ask again"; at most [MAX_PER_TRIGGER] times per moment and [MAX_TOTAL] in all.
 * Pure and Android-free: time and storage are injected.
 */
class PromptPolicy(private val store: JsonStore) {
    private val lock = Any()
    private var state: PromptState = PromptState.fromJson(store.load())
    private var askedThisLaunch = false

    fun snapshot(): PromptState = synchronized(lock) { state }

    /** True when this moment may be asked now. Counts nothing: a question that is queued but never reaches the screen uses up nothing. */
    fun canAsk(trigger: String, nowMs: Long): Boolean = synchronized(lock) {
        if (trigger !in Moment.ALL || askedThisLaunch || state.neverAsk) return false
        val today = epochDay(nowMs)
        if (today < state.snoozeUntilDay) return false
        if (state.lastPromptDay >= 0 && today - state.lastPromptDay < MIN_GAP_DAYS) return false
        if (state.total >= MAX_TOTAL || (state.perTrigger[trigger] ?: 0) >= MAX_PER_TRIGGER) return false
        true
    }

    /**
     * The question is on the screen now: count it as shown. False (and nothing counted) when a question was already shown this launch,
     * so the one-per-launch limit holds even if two get queued.
     */
    fun markShown(trigger: String, nowMs: Long): Boolean = synchronized(lock) {
        if (trigger !in Moment.ALL || askedThisLaunch) return false
        askedThisLaunch = true
        val today = epochDay(nowMs)
        update { it.copy(lastPromptDay = today, total = it.total + 1, perTrigger = it.perTrigger + (trigger to ((it.perTrigger[trigger] ?: 0) + 1))) }
        true
    }

    /** [canAsk] and, if so, [markShown] at once: for a caller that shows the question right away. */
    fun tryAsk(trigger: String, nowMs: Long): Boolean = synchronized(lock) { canAsk(trigger, nowMs) && markShown(trigger, nowMs) }

    /** "Not now" or closing the dialog. */
    fun onDismissed(nowMs: Long) = synchronized(lock) { update { it.copy(snoozeUntilDay = epochDay(nowMs) + SNOOZE_DAYS) } }

    /** "Don't ask again". */
    fun onNever() = synchronized(lock) { update { it.copy(neverAsk = true) } }

    /** Queue a body that could not be sent. Newest wins when full; anything older than [PENDING_MAX_AGE_DAYS] is dropped. */
    fun enqueue(body: String, nowMs: Long) = synchronized(lock) {
        update { it.copy(pending = (fresh(it.pending, nowMs) + PromptState.Pending(nowMs, body)).takeLast(PENDING_MAX)) }
    }

    fun takePending(nowMs: Long): List<PromptState.Pending> = synchronized(lock) {
        val list = fresh(state.pending, nowMs)
        update { it.copy(pending = emptyList()) }
        list
    }

    /** Declined or withdrawn consent: forget everything, including what was waiting to be sent. */
    fun wipe() = synchronized(lock) {
        store.clear()
        state = PromptState()
    }

    private fun fresh(list: List<PromptState.Pending>, nowMs: Long) = list.filter { nowMs - it.createdMs < PENDING_MAX_AGE_DAYS * MS_PER_DAY }

    private inline fun update(f: (PromptState) -> PromptState) {
        state = f(state)
        store.save(state.toJson())
    }

    companion object {
        const val MIN_GAP_DAYS = 3L
        const val SNOOZE_DAYS = 14L
        const val MAX_PER_TRIGGER = 2
        const val MAX_TOTAL = 6
        const val PENDING_MAX = 5
        const val PENDING_MAX_AGE_DAYS = 7L
    }
}

/** Bodies for POST {base}/v1/signal (the server's wire shape). Everything that can leave the phone is built here. */
object SignalPayload {
    const val NOTE_MAX = 500

    /** Which of "shown", "answered", "dismissed" an aggregate counter counts. */
    fun event(spec: PromptSpec, event: String): String = JSONObject()
        .put("app", HeartbeatPayload.APP).put("type", "event").put("form", spec.family)
        .put("trigger", spec.trigger).put("event", event).put("n", 1).toString()

    /** [chip] must be one of the spec's chips, else null (nothing is sent). The note is trimmed and cut to [NOTE_MAX]; blank = none. */
    fun answer(
        spec: PromptSpec, chip: String, note: String?, installId: String?, screen: String?, error: String?,
        appVersion: String, osSdk: Int, locale: String, daysAway: Long?,
    ): String? {
        if (chip !in spec.chips) return null
        val o = JSONObject()
            .put("app", HeartbeatPayload.APP).put("type", "answer").put("form", spec.family).put("trigger", spec.trigger)
            .put("answer", JSONArray().put(chip))
            .put("app_version", appVersion.take(32)).put("os_sdk", osSdk).put("locale", locale.take(8))
        installId?.takeIf { it.isNotEmpty() }?.let { o.put("sig_id", it) }
        note?.trim()?.takeIf { it.isNotEmpty() }?.let { o.put("note", it.take(NOTE_MAX)) }
        daysAway?.let { o.put("days_bucket", daysBucket(it)) }
        val ctx = JSONObject()
        LifecycleIds.clean(screen)?.let { ctx.put("screen", it) }
        LifecycleIds.clean(error)?.let { ctx.put("error", it) }
        if (ctx.length() > 0) o.put("ctx", ctx)
        return o.toString()
    }

    fun daysBucket(days: Long): String = when {
        days < 30 -> "14-29"
        days < 90 -> "30-89"
        else -> "90+"
    }
}
