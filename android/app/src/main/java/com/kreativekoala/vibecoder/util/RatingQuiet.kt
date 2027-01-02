package com.kreativekoala.vibecoder.util

/**
 * A visible failure that keeps the review ask quiet for a while (RatingKit.reportError), named by its short [code] (2027-01-01) so
 * rating_blocked_recent_error can be split by cause (lifecycle/RatingCounters "rating_err.<code>"). The code is noted first
 * (Enjoy.noteError, which RatingKit's ErrorCause adopts for a codeless report made just after) and so also rides on an
 * "Enjoying VibeBuild?" No sent within 10 minutes, like FailureReporter's codes. Never a message. Never throws.
 */
object RatingQuiet {
    fun error(code: String) {
        try { com.kreativekoala.enjoy.Enjoy.noteError(code) } catch (_: Throwable) {}
        try { com.kreativekoala.ratingkit.RatingKit.reportError() } catch (_: Throwable) {}
    }
}
