package com.kreativekoala.vibecoder.util

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.FailureReporter
import com.kreativekoala.vibecoder.R

/**
 * One place for the feedback a tap gives when it cannot do what it says (owner rule 2026-12-29: a tap must never silently do
 * nothing). A short message, and a report to [FailureReporter] for the cases we do not expect. Never throws.
 */
object TapFeedback {
    /** Where support mail goes (the Send feedback fallback). */
    const val SUPPORT_EMAIL = "support@kreativekoala.llc"

    /** Flow ids for the failure reporter (short, no user content). */
    const val FLOW_NO_APP = "tap_no_app"
    const val FLOW_PICKER = "tap_no_picker"

    /** Shows [res] (with [args]) as a short toast. */
    fun show(context: Context, @StringRes res: Int, vararg args: Any) {
        try {
            Toast.makeText(context.applicationContext, context.getString(res, *args), Toast.LENGTH_LONG).show()
        } catch (_: RuntimeException) {
            // no message is better than a crash (no looper, context gone)
        }
    }

    /** Sends [flow] to the failure reporter; [what] is a fixed label, never user content. */
    fun report(flow: String, what: String, t: Throwable? = null) {
        try { FailureReporter.failure(flow, t, what) } catch (_: Throwable) {}
    }

    /**
     * Starts [intent]. When nothing on the phone can take it (or the system refuses), shows [failRes] and reports [what].
     * Returns true when it started.
     */
    fun open(context: Context, intent: Intent, what: String, @StringRes failRes: Int = R.string.tap_no_browser, vararg failArgs: Any): Boolean {
        return try {
            // from a non-Activity context (application context) the system requires a new task, or startActivity throws
            if (activityOf(context) == null) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            show(context, failRes, *failArgs)
            report(FLOW_NO_APP, what)
            false
        } catch (e: SecurityException) {
            show(context, failRes, *failArgs)
            report(FLOW_NO_APP, what, e)
            false
        }
    }

    private fun activityOf(context: Context): android.app.Activity? {
        var c: Context? = context
        while (c is android.content.ContextWrapper) {
            if (c is android.app.Activity) return c
            c = c.baseContext
        }
        return null
    }

    /** Opens [url] in whatever handles it (a browser, Telegram, WhatsApp). */
    fun openUrl(context: Context, url: String, what: String, @StringRes failRes: Int = R.string.tap_no_browser): Boolean =
        open(context, viewIntent(url), what, failRes)

    fun viewIntent(url: String): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    /** The system share sheet for [text]. */
    fun shareText(context: Context, text: String, chooserTitle: String, what: String): Boolean {
        val send = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text) }
        return open(context, Intent.createChooser(send, chooserTitle).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), what, R.string.tap_no_share)
    }

    /** A mail to support; without a mail app the address is shown so it can be written down. */
    fun emailSupport(context: Context, subject: String): Boolean {
        val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:$SUPPORT_EMAIL"))
            .putExtra(Intent.EXTRA_SUBJECT, subject)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return open(context, intent, "email_support", R.string.tap_no_email, SUPPORT_EMAIL)
    }

    /**
     * Runs [launch] (an ActivityResult launcher for a system file picker or save dialog). Phones without the system documents app
     * throw: say so instead of crashing. Returns true when it started.
     */
    fun launchPicker(context: Context, what: String, launch: () -> Unit): Boolean {
        return try {
            launch()
            true
        } catch (e: ActivityNotFoundException) {
            show(context, R.string.tap_no_file_picker)
            report(FLOW_PICKER, what)
            false
        }
    }
}
