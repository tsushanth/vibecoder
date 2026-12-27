package com.kreativekoala.vibecoder.util

import android.content.Context
import com.kreativekoala.ratingkit.RatingEvent
import com.kreativekoala.vibecoder.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.util.concurrent.TimeUnit

/**
 * Store-page fallback for the Play review card (2026-12-26). Google silently skips the in-app review dialog when its quota for this
 * user is used up: launchReviewFlow then returns in well under a second and nothing is shown (RatingKit reports it as a FlowResult with
 * likelyShown = false; 6 of 18 real asks between 22 and 26 Dec). Those people never got any way to rate. After such a skipped dialog
 * the main screen shows a small "Rate VibeBuild" banner (the approved Settings row text, no new wording) that opens the Play listing.
 *
 * Not gated on how the person feels (no "Enjoying?" answer is read here): it follows only Play's own skip, so it is not review gating.
 * Never after a dialog that probably showed. At most [MAX_OFFERS] times per install, [GAP_DAYS] apart, never again once tapped,
 * never on store robots / non-Play installs (RobotDevice). Switch: BuildConfig.RATING_STORE_FALLBACK.
 */
object RatingFallback {
    const val MAX_OFFERS = 2
    const val GAP_DAYS = 30L

    private const val PREFS = "rating_fallback"
    private const val KEY_OFFERS = "offers"
    private const val KEY_LAST_OFFER_AT = "last_offer_at"
    private const val KEY_TAPPED = "tapped"

    /** Pure rule, unit tested. */
    fun shouldOffer(likelyShown: Boolean, robot: Boolean, tapped: Boolean, offers: Int, lastOfferAt: Long, now: Long, enabled: Boolean = true): Boolean =
        enabled && !likelyShown && !robot && !tapped && offers < MAX_OFFERS &&
            (lastOfferAt == 0L || now - lastOfferAt >= TimeUnit.DAYS.toMillis(GAP_DAYS))

    private val _offer = MutableStateFlow(false)
    /** True while the banner should be on screen (this process only: a banner that was never seen is not carried over). */
    val offer: StateFlow<Boolean> = _offer

    /** RatingKit event listener hook (Application). Only a finished flow that Play skipped can raise the banner. */
    fun onRating(context: Context, event: RatingEvent) {
        if (event !is RatingEvent.FlowResult) return
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(context) != null } catch (_: Throwable) { false }
        val now = System.currentTimeMillis()
        if (!shouldOffer(event.likelyShown, robot, p.getBoolean(KEY_TAPPED, false), p.getInt(KEY_OFFERS, 0), p.getLong(KEY_LAST_OFFER_AT, 0L), now,
                BuildConfig.RATING_STORE_FALLBACK)) return
        p.edit().putInt(KEY_OFFERS, p.getInt(KEY_OFFERS, 0) + 1).putLong(KEY_LAST_OFFER_AT, now).apply()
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
