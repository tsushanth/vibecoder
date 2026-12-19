package com.kreativekoala.vibecoder.ui.main

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.AutopilotAccountCredits
import com.kreativekoala.vibecoder.ui.apps.autopilot.shortDate

/**
 * The one-time "Autopilot credits" notice, on the first open after credits start (docs/PRICING.md). Shown only when the server
 * returns a balance (its Pro gate is on), so it never talks about credits that do not exist yet. Closing it in any way stores
 * the flag and it never comes back.
 */
object AutopilotCreditsNotice {
    private const val PREFS = "app_prefs"
    const val PREF_SEEN = "autopilot_credits_notice_seen"

    /** What the notice shows. The ideas count shown is free / 4: an idea (1) plus approving its change (3). */
    data class Content(val free: Int, val pro: Int, val left: Int, val resetsAt: String)

    fun content(seen: Boolean, credits: AutopilotAccountCredits?): Content? {
        if (seen || credits == null) return null
        val left = credits.left ?: return null
        val resets = credits.resetsAt?.takeIf { it.length >= 10 } ?: return null
        val free = credits.freeGrant ?: return null
        val pro = credits.proGrant ?: return null
        if (free <= 0 || pro <= 0 || left < 0) return null
        return Content(free = free, pro = pro, left = left, resetsAt = resets)
    }

    fun seen(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(PREF_SEEN, false)

    fun markSeen(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PREF_SEEN, true).apply()
    }
}

/** [onClose] stores the flag; [onSeeBalance] also takes the person to their apps, where each app's Autopilot shows the balance. */
@Composable
fun AutopilotCreditsDialog(c: AutopilotCreditsNotice.Content, onClose: () -> Unit, onSeeBalance: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.autopilot_notice_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(stringResource(R.string.autopilot_notice_free, c.free, c.free / 4))
                Text(stringResource(R.string.autopilot_notice_costs))
                Text(pluralStringResource(R.plurals.autopilot_credits_pro_grant, c.pro, c.pro))
                Text(pluralStringResource(R.plurals.autopilot_credits_left, c.left, c.left, shortDate(c.resetsAt)))
            }
        },
        confirmButton = { TextButton(onClick = onSeeBalance) { Text(stringResource(R.string.autopilot_notice_see)) } },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.autopilot_notice_ok)) } },
    )
}
