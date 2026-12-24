package com.kreativekoala.vibecoder.util

import android.app.Activity
import com.kreativekoala.enjoy.Enjoy
import com.kreativekoala.ratingkit.RatingKit

/**
 * App glue for "Enjoying VibeBuild?" (RatingKit-Android `:enjoy`). Yes says thanks; No asks "What could be better?" (optional
 * text) and sends it to https://kreativekoala.llc/api/feedback (HttpSink: package, version, locale, answer, text, placement).
 *
 * Called only at VibeBuild's two success moments, which are also its calm moments: the user closed the preview of a finished
 * build that ran without errors (Create screen), and an APK export finished without an error (app detail screen). The success
 * counts first, then RatingKit gets its usual moment (the review ask always goes first), then the question may show. The library
 * owns eligibility, with no app-side override: from the first success, at most once per session, 14 days after Yes, 3 after No,
 * next session after a dismissal, and away from any session with the review ask or the WhatsNew card. The answer never decides whether Play's review card shows.
 */
object EnjoyPrompt {
    const val PLACEMENT_AFTER_BUILD = "after_build"
    const val PLACEMENT_AFTER_EXPORT = "after_export"

    fun onSuccess(activity: Activity, placement: String) {
        Enjoy.recordSuccess(activity, if (placement == PLACEMENT_AFTER_EXPORT) "export_done" else "build_done")
        RatingKit.trackAction(activity)
        Enjoy.maybeShow(activity, placement)
    }
}
