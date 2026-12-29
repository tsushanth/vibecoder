package com.kreativekoala.vibecoder.util

import com.kreativekoala.ratingkit.RatingPolicy

/**
 * VibeBuild's RatingKit schedule. The portfolio default (2 days since first open + 2 moments) is out of reach for this
 * audience, since most users never come back on a later day. So: one finished build the user actually opened is enough, with no
 * day gate. Everything else stays at the portfolio standard: a 2-hour quiet period after a visible error and at most 3 asks per
 * install, with shorter gaps (30, then 60 days) than the default 60/120.
 *
 * "Likely shown" needs 3 s here, not the portfolio's 1 s (2026-12-29): 22-26 Dec had 12 flows over 1 s and 0 new Play ratings, so
 * 1-3 s returns are treated as Play not drawing the card. Set through the existing [RatingPolicy.Config.shownMinMillis] parameter, so
 * the shared RatingKit default (1 s) and every other app stay as they are. A flow under 3 s does not use one of the 3 asks and waits
 * the library's 7-day retry, the same as a sub-second one always did.
 */
object RatingConfig {
    const val SHOWN_MIN_MILLIS = 3_000L

    val VIBEBUILD = RatingPolicy.Config(
        minMoments = 1,
        minDaysSinceFirstOpen = 0,
        errorQuietHours = 2,
        maxAttempts = 3,
        gapsDays = listOf(30, 60),
        shownMinMillis = SHOWN_MIN_MILLIS,
    )
}
