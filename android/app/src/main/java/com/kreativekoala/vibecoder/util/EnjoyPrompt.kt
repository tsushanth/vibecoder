package com.kreativekoala.vibecoder.util

import android.app.Activity
import com.kreativekoala.enjoy.Enjoy
import com.kreativekoala.ratingkit.RatingKit

/**
 * App glue for "Enjoying VibeBuild?" (RatingKit-Android `:enjoy`). Yes says thanks; No asks "What could be better?" (optional
 * text) and sends it to https://kreativekoala.llc/api/feedback (HttpSink: package, version, locale, answer, text, placement).
 *
 * Called at VibeBuild's success moments (owner rules 2026-12-23: after any finished action, from the first; 2026-12-29: while the
 * person is looking at the result): the first build's preview is on screen (activation), a change (tweak) finished, the app was
 * published, or an APK export finished and the person is back from the download/install handoff. [EnjoyMoment] decides when:
 * the result screen in front, nothing running, no share sheet or dialog on top, calm for a moment. The success
 * counts first, then RatingKit gets its usual moment (the review ask always goes first), then the question may show. The library
 * owns eligibility, with no app-side override: from the first success, at most once per session, 3 days after Yes or No ([YES_WAIT_DAYS], [NO_WAIT_DAYS]),
 * next session after a dismissal, and away from any session with the review ask or the WhatsNew card. The answer never decides whether Play's review card shows.
 */
object EnjoyPrompt {
    const val PLACEMENT_AFTER_BUILD = "after_build"
    const val PLACEMENT_AFTER_EXPORT = "after_export"
    const val PLACEMENT_AFTER_CHANGE = "after_change"
    const val PLACEMENT_AFTER_PUBLISH = "after_publish"

    /** Days the question waits after a Yes (owner 2026-12-26: 3, was the library default 14). */
    const val YES_WAIT_DAYS = 3
    /** Days the question waits after a No, counted from the No tap (library default, unchanged). */
    const val NO_WAIT_DAYS = 3

    /** The Enjoy module's config for VibeBuild; only the waits differ from the library defaults. */
    fun config(appName: String): Enjoy.Config =
        Enjoy.Config(appName = appName, yesWaitDays = YES_WAIT_DAYS, noWaitDays = NO_WAIT_DAYS)

    /** The "last finished action" id the library keeps (attached to a No answer). */
    fun actionId(placement: String): String = when (placement) {
        PLACEMENT_AFTER_EXPORT -> "export_done"
        PLACEMENT_AFTER_CHANGE -> "change_done"
        PLACEMENT_AFTER_PUBLISH -> "publish_done"
        else -> "build_done"
    }

    fun onSuccess(activity: Activity, placement: String) {
        // A finished action: the next return to the main screen is a calm moment for Play's update dialog (shows nothing here).
        com.kreativekoala.update.InAppUpdate.noteCalmMoment()
        Enjoy.recordSuccess(activity, actionId(placement))
        RatingKit.trackAction(activity)
        Enjoy.maybeShow(activity, placement)
    }
}
