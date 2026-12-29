package com.kreativekoala.vibecoder.util

import android.content.Context
import com.kreativekoala.ratingkit.RatingEvent
import com.kreativekoala.vibecoder.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.util.concurrent.TimeUnit

/**
 * Store-page fallback for the Play review card. Google often skips or hides the in-app review dialog, and never says whether it
 * showed: 22-26 Dec had 12 flows that looked shown and 0 new Play ratings. So the main screen offers a small "Rate VibeBuild" banner
 * (the approved Settings row text, no new wording) that opens the Play listing.
 *
 * When (2026-12-29, was: only right after a flow Play skipped): once, [DELAY_DAYS] days after any review dialog, whether or not it
 * looked shown. A finished review flow ([RatingEvent.FlowResult]) remembers its time; the banner is offered the first time the main
 * screen comes up [DELAY_DAYS] or more days later, then the remembered time is cleared. Never in a session that already asked for a
 * review (one prompt per session, and the review card always comes first).
 *
 * Not gated on how the person feels (no "Enjoying?" answer is read here): it follows only the review flow's own timing, so it is not
 * review gating. At most [MAX_OFFERS] times per install, [GAP_DAYS] apart, never again once tapped, never on store robots / non-Play
 * installs (RobotDevice). Switch: BuildConfig.RATING_STORE_FALLBACK.
 */
object RatingFallback {
    const val MAX_OFFERS = 2
    const val GAP_DAYS = 30L
    const val DELAY_DAYS = 3L

    private const val PREFS = "rating_fallback"
    private const val KEY_OFFERS = "offers"
    private const val KEY_LAST_OFFER_AT = "last_offer_at"
    private const val KEY_TAPPED = "tapped"
    private const val KEY_DIALOG_AT = "dialog_at"

    /** Pure rule, unit tested. [dialogAt]: when the review flow that is still waiting for its banner finished (0 = none). */
    fun shouldOffer(
        dialogAt: Long,
        robot: Boolean,
        tapped: Boolean,
        offers: Int,
        lastOfferAt: Long,
        now: Long,
        askedThisSession: Boolean = false,
        enabled: Boolean = true,
    ): Boolean =
        enabled && dialogAt > 0L && now - dialogAt >= TimeUnit.DAYS.toMillis(DELAY_DAYS) &&
            !askedThisSession && !robot && !tapped && offers < MAX_OFFERS &&
            (lastOfferAt == 0L || now - lastOfferAt >= TimeUnit.DAYS.toMillis(GAP_DAYS))

    /** The time to remember after a finished review flow: the earliest one still waiting is kept, so a later flow never delays it. */
    fun dialogAtAfterFlow(current: Long, now: Long): Long = if (current > 0L) current else now

    private val _offer = MutableStateFlow(false)
    /** True while the banner should be on screen (this process only: a banner that was never seen is not carried over). */
    val offer: StateFlow<Boolean> = _offer

    /** RatingKit event listener hook (Application). Any finished review flow starts the [DELAY_DAYS] wait. Shows nothing. */
    fun onRating(context: Context, event: RatingEvent) {
        if (event !is RatingEvent.FlowResult) return
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.edit().putLong(KEY_DIALOG_AT, dialogAtAfterFlow(p.getLong(KEY_DIALOG_AT, 0L), System.currentTimeMillis())).apply()
    }

    /** The main screen is showing (each resume): raise the banner if a review flow finished [DELAY_DAYS]+ days ago. */
    fun check(context: Context) {
        if (_offer.value) return
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(context) != null } catch (_: Throwable) { false }
        val asked = try { com.kreativekoala.ratingkit.RatingKit.askedThisSession() } catch (_: Throwable) { false }
        val now = System.currentTimeMillis()
        if (!shouldOffer(p.getLong(KEY_DIALOG_AT, 0L), robot, p.getBoolean(KEY_TAPPED, false), p.getInt(KEY_OFFERS, 0),
                p.getLong(KEY_LAST_OFFER_AT, 0L), now, asked, BuildConfig.RATING_STORE_FALLBACK)) return
        p.edit().putInt(KEY_OFFERS, p.getInt(KEY_OFFERS, 0) + 1).putLong(KEY_LAST_OFFER_AT, now).putLong(KEY_DIALOG_AT, 0L).apply()
        _offer.value = true
        com.kreativekoala.vibecoder.lifecycle.RatingCounters.count(TRIGGER, "shown")
    }

    /** The banner was tapped: open the Play listing and never offer it again. */
    fun onTap(context: Context) {
        _offer.value = false
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_TAPPED, true).apply()
        val opened = PlayStoreLinks.openListing(context)
        com.kreativekoala.vibecoder.lifecycle.RatingCounters.count(if (opened) TRIGGER else "${TRIGGER}_open_failed", "answered")
    }

    fun onDismiss() {
        if (!_offer.value) return
        _offer.value = false
        com.kreativekoala.vibecoder.lifecycle.RatingCounters.count(TRIGGER, "dismissed")
    }

    const val TRIGGER = "rating_store"
    /** The Settings "Rate VibeBuild" row was tapped (counted so all paths to the Play listing are visible). */
    const val TRIGGER_SETTINGS = "rating_store_settings"
}
