package com.kreativekoala.vibecoder.util

import android.app.Activity
import com.kreativekoala.enjoy.Enjoy
import com.kreativekoala.ratingkit.RatingKit

/**
 * App glue for "Enjoying VibeBuild?" (RatingKit-Android `:enjoy`). Yes says thanks; No asks "What could be better?" (optional
 * text) and sends it to https://kreativekoala.llc/api/feedback (HttpSink: package, version, locale, answer, text, placement).
 *
 * Called at VibeBuild's success moments, each at a calm point (owner rule 2026-12-23: after any finished action, from the first):
 * the user closed the preview of a finished build that ran without errors, a change (tweak) finished, the app was published
 * (Create screen and app detail screen; a change or publish made inside the preview waits until the preview closes), and an APK
 * export finished without an error (app detail screen). The success
 * counts first, then RatingKit gets its usual moment (the review ask always goes first), then the question may show. The library
 * owns eligibility, with no app-side override: from the first success, at most once per session, 14 days after Yes, 3 after No,
 * next session after a dismissal, and away from any session with the review ask or the WhatsNew card. The answer never decides whether Play's review card shows.
 */
object EnjoyPrompt {
    const val PLACEMENT_AFTER_BUILD = "after_build"
    const val PLACEMENT_AFTER_EXPORT = "after_export"
    const val PLACEMENT_AFTER_CHANGE = "after_change"
    const val PLACEMENT_AFTER_PUBLISH = "after_publish"

    /** The "last finished action" id the library keeps (attached to a No answer). */
    fun actionId(placement: String): String = when (placement) {
        PLACEMENT_AFTER_EXPORT -> "export_done"
        PLACEMENT_AFTER_CHANGE -> "change_done"
        PLACEMENT_AFTER_PUBLISH -> "publish_done"
        else -> "build_done"
    }

    fun onSuccess(activity: Activity, placement: String) {
        Enjoy.recordSuccess(activity, actionId(placement))
        RatingKit.trackAction(activity)
        Enjoy.maybeShow(activity, placement)
    }
}
