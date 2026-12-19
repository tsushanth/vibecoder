package com.kreativekoala.vibecoder.data.model

import com.google.gson.annotations.SerializedName
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToInt

// Autopilot (GET/PUT api/projects/{id}/autopilot, docs/AUTOPILOT.md). Wire types as Gson fills them (every field nullable), then
// Autopilot.parse() turns them into what the card shows, defensively, mirroring web/src/lib/autopilot.ts. The server never claims an
// effect below 20 visitors a week, and neither does the card: a "too few" verdict never shows a percentage.

data class AutopilotStatusDto(
    @SerializedName("available") val available: Boolean? = null,
    @SerializedName("enabled") val enabled: Boolean? = null,
    @SerializedName("goal") val goal: String? = null,
    @SerializedName("goals") val goals: List<String?>? = null,
    @SerializedName("published") val published: Boolean? = null,
    @SerializedName("needs_pro") val needsPro: Boolean? = null,
    /** True only while the server's Pro gate (AUTOPILOT_PRO_GATE) is on. Missing = false: the card then looks exactly as before. */
    @SerializedName("pro_gate") val proGate: Boolean? = null,
    /** On, but too few credits left for the next idea (free or Pro): no new proposals. Undo, skip and history still work. */
    @SerializedName("paused") val paused: Boolean? = null,
    /** This month's Autopilot credits. Null whenever pro_gate is false. */
    @SerializedName("credits") val credits: AutopilotCreditsDto? = null,
    @SerializedName("now") val now: Map<String, Double?>? = null,
    @SerializedName("current") val current: AutopilotProposalDto? = null,
    @SerializedName("history") val history: List<AutopilotProposalDto?>? = null
)

/** credits: { plan, left, grant, spent, resets_at, cost: { idea, change, undo }, pro_grant }. */
data class AutopilotCreditsDto(
    @SerializedName("plan") val plan: String? = null,
    @SerializedName("left") val left: Double? = null,
    @SerializedName("grant") val grant: Double? = null,
    @SerializedName("spent") val spent: Double? = null,
    /** The first instant of next month, UTC (ISO time). */
    @SerializedName("resets_at") val resetsAt: String? = null,
    @SerializedName("cost") val cost: AutopilotCostDto? = null,
    @SerializedName("pro_grant") val proGrant: Double? = null
)

data class AutopilotCostDto(
    @SerializedName("idea") val idea: Double? = null,
    @SerializedName("change") val change: Double? = null,
    @SerializedName("undo") val undo: Double? = null
)

data class AutopilotProposalDto(
    @SerializedName("id") val id: String? = null,
    @SerializedName("goal") val goal: String? = null,
    @SerializedName("status") val status: String? = null,
    @SerializedName("change_text") val changeText: String? = null,
    @SerializedName("reason") val reason: String? = null,
    @SerializedName("risk") val risk: String? = null,
    @SerializedName("created_at") val createdAt: String? = null,
    @SerializedName("made_at") val madeAt: String? = null,
    @SerializedName("reverted_at") val revertedAt: String? = null,
    @SerializedName("expires_at") val expiresAt: String? = null,
    @SerializedName("measure_on") val measureOn: String? = null,
    @SerializedName("before_value") val beforeValue: Double? = null,
    @SerializedName("before_visitors") val beforeVisitors: Double? = null,
    @SerializedName("after_value") val afterValue: Double? = null,
    @SerializedName("after_visitors") val afterVisitors: Double? = null,
    @SerializedName("verdict") val verdict: String? = null,
    @SerializedName("change_percent") val changePercent: Double? = null,
    @SerializedName("manual_change") val manualChange: Boolean? = null,
    @SerializedName("can_undo") val canUndo: Boolean? = null,
    @SerializedName("error_code") val errorCode: String? = null
)

/** PUT body. Gson leaves null fields out, so only what is set is sent. */
data class AutopilotSettingRequest(
    @SerializedName("enabled") val enabled: Boolean? = null,
    @SerializedName("goal") val goal: String? = null,
    @SerializedName("lang") val lang: String? = null
)

data class AutopilotSettingResponse(
    @SerializedName("success") val success: Boolean? = null,
    @SerializedName("enabled") val enabled: Boolean? = null,
    @SerializedName("goal") val goal: String? = null
)

data class AutopilotUndoRequest(@SerializedName("confirm") val confirm: Boolean? = null)

data class AutopilotProposalResponse(@SerializedName("proposal") val proposal: AutopilotProposalDto? = null)

/** GET api/offers/winback. */
data class WinbackEligibilityResponse(
    @SerializedName("success") val success: Boolean? = null,
    @SerializedName("eligible") val eligible: Boolean? = null,
    @SerializedName("offerTag") val offerTag: String? = null,
    @SerializedName("arm") val arm: String? = null,
    @SerializedName("reason") val reason: String? = null
)

/** POST api/offers/winback/events. Gson leaves a null [props] out. */
data class WinbackEventRequest(
    @SerializedName("event") val event: String,
    @SerializedName("props") val props: Map<String, String>? = null
)

enum class AutopilotGoal(val wire: String) {
    VISITORS("visitors"), SIGNUPS("signups"), RETURNING("returning");
    companion object { fun of(v: String?): AutopilotGoal? = entries.firstOrNull { it.wire == v } }
}

enum class AutopilotProposalStatus(val wire: String) {
    PROPOSED("proposed"), MAKING("making"), MADE("made"), SKIPPED("skipped"), EXPIRED("expired"), FAILED("failed"), REVERTED("reverted"), MEASURED("measured");
    companion object { fun of(v: String?): AutopilotProposalStatus? = entries.firstOrNull { it.wire == v } }
}

enum class AutopilotRisk { COPY, LAYOUT, FEATURE }

enum class AutopilotVerdict { TOO_FEW, EARLY, CLEAR }

data class AutopilotProposal(
    val id: String,
    val goal: AutopilotGoal,
    val status: AutopilotProposalStatus,
    val changeText: String,
    val reason: String,
    val risk: AutopilotRisk,
    val createdAt: String,
    /** Days as "yyyy-MM-dd" (the first 10 characters of the server's timestamp), or null. */
    val madeAt: String?,
    val revertedAt: String?,
    val expiresAt: String?,
    val measureOn: String?,
    val before: Int?,
    val beforeVisitors: Int?,
    val after: Int?,
    val afterVisitors: Int?,
    val verdict: AutopilotVerdict?,
    /** Null whenever the verdict is too_few or missing, whatever the server sent. */
    val changePercent: Int?,
    val manualChange: Boolean,
    val canUndo: Boolean,
    val errorCode: String?
)

data class AutopilotStatus(
    val enabled: Boolean,
    val goal: AutopilotGoal,
    val goals: List<AutopilotGoal>,
    val published: Boolean,
    val needsPro: Boolean,
    val now: Map<AutopilotGoal, Int>,
    val current: AutopilotProposal?,
    val history: List<AutopilotProposal>,
    /** The Pro gate is on. While false, [paused] and [credits] are always false/null and nothing about Pro or credits is added. */
    val proGate: Boolean = false,
    val paused: Boolean = false,
    val credits: AutopilotCredits? = null
) {
    /** The card polls while a change is being made. */
    val shouldPoll: Boolean get() = current?.status == AutopilotProposalStatus.MAKING
    /** The newest proposal's status, to notice a change finishing in the background. */
    val latestStatus: AutopilotProposalStatus? get() = current?.status ?: history.firstOrNull()?.status
}

/** Which result line a proposal shows. Only [Early] and [Clear] carry a percentage. */
sealed class AutopilotResult {
    data object None : AutopilotResult()
    data class Pending(val date: String) : AutopilotResult()
    data class TooFew(val before: Int, val after: Int) : AutopilotResult()
    data class Early(val before: Int, val after: Int, val percent: Int?) : AutopilotResult()
    data class Clear(val before: Int, val after: Int, val percent: Int?) : AutopilotResult()
}

enum class AutopilotPlan { FREE, PRO }

/** This month's Autopilot credits (Pro gate on only). [resetsAt] is the UTC day they reset, "yyyy-MM-dd". */
data class AutopilotCredits(
    val plan: AutopilotPlan,
    val left: Int,
    val grant: Int,
    val spent: Int,
    val resetsAt: String,
    val ideaCost: Int,
    val changeCost: Int,
    val proGrant: Int
)

/** The plain explanation shown when the credits ran out (needs_pro, paused, or a 402). */
sealed class AutopilotOutOfCredits {
    /** "You've used this month's [grant] free Autopilot credits. They reset on [resetsAt]. Pro gives you [proGrant] credits a month." */
    data class Free(val grant: Int, val resetsAt: String, val proGrant: Int) : AutopilotOutOfCredits()
    /** "You've used this month's [grant] Pro credits. They reset on [resetsAt]." No buy button. */
    data class Pro(val grant: Int, val resetsAt: String) : AutopilotOutOfCredits()
}

/**
 * What the card adds while the Pro gate is on: the balance line ([balance]), each action's cost ([ideaCost] near the switch and goal
 * picker, [approveCost] on the Approve button; Undo is free and shows none), the explanation at zero ([out]), the Get Pro button and the
 * place for the win-back offer (free plan at zero only), whether the "next idea" line hides, and whether the card's own error line hides
 * because [out] already explains it. [NONE] (gate off) adds nothing.
 */
data class AutopilotProView(
    val balance: AutopilotCredits?,
    val ideaCost: Int?,
    val approveCost: Int?,
    val out: AutopilotOutOfCredits?,
    val showBuyPro: Boolean,
    val offerSlot: Boolean,
    val hideWaiting: Boolean,
    val hideError: Boolean
) {
    companion object {
        val NONE = AutopilotProView(balance = null, ideaCost = null, approveCost = null, out = null, showBuyPro = false, offerSlot = false, hideWaiting = false, hideError = false)
    }
}

/** What the card shows for a failed call: one of these words, never server text. */
enum class AutopilotError(val code: String) {
    NOT_PUBLISHED("not_published"), NO_SIGN_IN("no_sign_in"), NEEDS_PRO("needs_pro"), NO_CREDITS("no_credits"), LATER_CHANGES("later_changes"), EXPIRED("expired"),
    NOT_OPEN("not_open"), CANNOT_UNDO("cannot_undo"), REVERT_FAILED("revert_failed"), GENERIC("generic");
    companion object { fun of(code: String?): AutopilotError = entries.firstOrNull { it.code == code && it != GENERIC } ?: GENERIC }
}

object Autopilot {
    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}")
    const val MAX_HISTORY = 8
    const val POLL_MS = 4_000L
    const val DEFAULT_FREE_GRANT = 20
    const val DEFAULT_PRO_GRANT = 250
    const val DEFAULT_IDEA_COST = 1
    const val DEFAULT_CHANGE_COST = 3

    private fun day(v: String?): String? = v?.takeIf { DAY.containsMatchIn(it) }?.take(10)
    private fun count(v: Double?): Int? = v?.takeIf { it.isFinite() }?.roundToInt()

    fun parseProposal(d: AutopilotProposalDto?): AutopilotProposal? {
        if (d == null) return null
        val id = d.id?.takeIf { UUID.matches(it) } ?: return null
        val goal = AutopilotGoal.of(d.goal) ?: return null
        val status = AutopilotProposalStatus.of(d.status) ?: return null
        val changeText = d.changeText?.take(600)?.takeIf { it.isNotBlank() } ?: return null
        val reason = d.reason?.take(400)?.takeIf { it.isNotBlank() } ?: return null
        val verdict = when (d.verdict) { "too_few" -> AutopilotVerdict.TOO_FEW; "early" -> AutopilotVerdict.EARLY; "clear" -> AutopilotVerdict.CLEAR; else -> null }
        return AutopilotProposal(
            id = id, goal = goal, status = status, changeText = changeText, reason = reason,
            risk = when (d.risk) { "copy" -> AutopilotRisk.COPY; "layout" -> AutopilotRisk.LAYOUT; else -> AutopilotRisk.FEATURE },
            createdAt = d.createdAt?.take(40).orEmpty(),
            madeAt = day(d.madeAt), revertedAt = day(d.revertedAt), expiresAt = day(d.expiresAt), measureOn = day(d.measureOn),
            before = count(d.beforeValue), beforeVisitors = count(d.beforeVisitors), after = count(d.afterValue), afterVisitors = count(d.afterVisitors),
            verdict = verdict,
            changePercent = if (verdict != null && verdict != AutopilotVerdict.TOO_FEW) count(d.changePercent) else null,
            manualChange = d.manualChange == true, canUndo = d.canUndo == true,
            errorCode = d.errorCode?.take(40)
        )
    }

    /** Null when the card is hidden: available false, or an answer that is not one of ours. */
    fun parseStatus(d: AutopilotStatusDto?): AutopilotStatus? {
        if (d == null || d.available != true) return null
        val proGate = d.proGate == true
        val goals = d.goals?.mapNotNull { AutopilotGoal.of(it) }?.distinct() ?: listOf(AutopilotGoal.VISITORS, AutopilotGoal.RETURNING)
        val now = AutopilotGoal.entries.associateWith { g -> d.now?.get(g.wire)?.let(::count)?.coerceAtLeast(0) ?: 0 }
        return AutopilotStatus(
            enabled = d.enabled == true,
            goal = AutopilotGoal.of(d.goal) ?: AutopilotGoal.VISITORS,
            goals = goals.ifEmpty { listOf(AutopilotGoal.VISITORS) },
            published = d.published == true,
            needsPro = d.needsPro == true,
            now = now,
            current = parseProposal(d.current),
            history = d.history.orEmpty().mapNotNull { parseProposal(it) }.take(MAX_HISTORY),
            proGate = proGate,
            paused = proGate && d.paused == true,
            credits = if (proGate) parseCredits(d.credits) else null
        )
    }

    /** Null unless plan, left and resets_at are all usable; the rest fall back to today's defaults. */
    fun parseCredits(d: AutopilotCreditsDto?): AutopilotCredits? {
        if (d == null) return null
        val plan = when (d.plan) { "free" -> AutopilotPlan.FREE; "pro" -> AutopilotPlan.PRO; else -> return null }
        val left = count(d.left)?.coerceAtLeast(0) ?: return null
        val resetsAt = day(d.resetsAt) ?: return null
        val proGrant = count(d.proGrant)?.takeIf { it > 0 } ?: DEFAULT_PRO_GRANT
        return AutopilotCredits(
            plan = plan, left = left,
            grant = count(d.grant)?.takeIf { it > 0 } ?: if (plan == AutopilotPlan.PRO) proGrant else DEFAULT_FREE_GRANT,
            spent = count(d.spent)?.coerceAtLeast(0) ?: 0,
            resetsAt = resetsAt,
            ideaCost = count(d.cost?.idea)?.takeIf { it > 0 } ?: DEFAULT_IDEA_COST,
            changeCost = count(d.cost?.change)?.takeIf { it > 0 } ?: DEFAULT_CHANGE_COST,
            proGrant = proGrant
        )
    }

    /**
     * The Pro and credit additions to the card. Everything is off unless the server's Pro gate is on, so with pro_gate false or missing
     * the card looks and behaves exactly as before. [error] is the card's last action error: a 402 answers { code: needs_pro } (free
     * plan) or { code: no_credits } (Pro).
     */
    fun proView(s: AutopilotStatus, error: AutopilotError? = null): AutopilotProView {
        if (!s.proGate) return AutopilotProView.NONE
        // The needs-Pro state the card already shows: off, published, needs_pro. Off and unpublished keeps the "publish first" line only.
        val needsPro = s.needsPro && (s.enabled || s.published)
        val creditError = error == AutopilotError.NEEDS_PRO || error == AutopilotError.NO_CREDITS
        val atZero = needsPro || s.paused || creditError
        val c = s.credits
        if (c == null) {
            // Gate on but no usable credits block: no numbers to show, so keep #546's behaviour (Get Pro on needs_pro, paused or 402).
            val buy = atZero && error != AutopilotError.NO_CREDITS
            return AutopilotProView.NONE.copy(showBuyPro = buy, offerSlot = buy, hideWaiting = s.paused)
        }
        val plan = when (error) {
            AutopilotError.NEEDS_PRO -> AutopilotPlan.FREE
            AutopilotError.NO_CREDITS -> AutopilotPlan.PRO
            else -> c.plan
        }
        val out = if (!atZero) null else when (plan) {
            AutopilotPlan.FREE -> AutopilotOutOfCredits.Free(grant = c.grant, resetsAt = c.resetsAt, proGrant = c.proGrant)
            AutopilotPlan.PRO -> AutopilotOutOfCredits.Pro(grant = c.grant, resetsAt = c.resetsAt)
        }
        val buy = out is AutopilotOutOfCredits.Free
        return AutopilotProView(
            balance = c, ideaCost = c.ideaCost, approveCost = c.changeCost, out = out,
            showBuyPro = buy, offerSlot = buy, hideWaiting = s.paused, hideError = out != null && creditError
        )
    }

    /** Same rule as web resultLine(): made and waiting -> the date results come; too few -> numbers only; early/clear -> with percent. */
    fun resultLine(p: AutopilotProposal): AutopilotResult {
        if (p.status == AutopilotProposalStatus.MADE && p.measureOn != null) return AutopilotResult.Pending(p.measureOn)
        val before = p.before ?: return AutopilotResult.None
        val after = p.after ?: return AutopilotResult.None
        return when (p.verdict) {
            null -> AutopilotResult.None
            AutopilotVerdict.TOO_FEW -> AutopilotResult.TooFew(before, after)
            AutopilotVerdict.EARLY -> AutopilotResult.Early(before, after, p.changePercent)
            AutopilotVerdict.CLEAR -> AutopilotResult.Clear(before, after, p.changePercent)
        }
    }

    /** "+50%" / "-12%" in the locale's percent style; empty when there is no number. */
    fun formatPercent(percent: Int?, locale: Locale): String {
        if (percent == null) return ""
        val f = NumberFormat.getPercentInstance(locale)
        val s = f.format(percent / 100.0)
        return if (percent > 0) "+$s" else s
    }

    /** The error code in a failed call's JSON body ({ code } or { error }), if it is a short plain code. */
    fun codeFromBody(body: String?): String? {
        if (body.isNullOrBlank()) return null
        val m = Regex("\"code\"\\s*:\\s*\"([a-z_]{1,40})\"").find(body) ?: Regex("\"error\"\\s*:\\s*\"([a-z_]{1,40})\"").find(body)
        return m?.groupValues?.get(1)
    }

    /** Statuses for which the card is hidden instead of showing an error. */
    fun hidesCard(httpCode: Int): Boolean = httpCode == 401 || httpCode == 403 || httpCode == 404 || httpCode == 503
}
