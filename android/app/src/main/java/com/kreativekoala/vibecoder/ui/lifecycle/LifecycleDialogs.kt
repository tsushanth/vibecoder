package com.kreativekoala.vibecoder.ui.lifecycle

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.rememberCoroutineScope
import com.kreativekoala.vibecoder.lifecycle.DeleteOutcome
import com.kreativekoala.vibecoder.lifecycle.LifecycleGate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import com.kreativekoala.vibecoder.lifecycle.LifecycleReporter
import com.kreativekoala.vibecoder.lifecycle.Moment
import com.kreativekoala.vibecoder.lifecycle.RiskPrompts
import com.kreativekoala.vibecoder.lifecycle.SignalPayload
import com.kreativekoala.vibecoder.ui.theme.DarkSurfaceElevated
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.TextTertiary

/** The question text per moment. Every string is a resource, in every shipped language. */
@StringRes
fun questionRes(trigger: String): Int = when (trigger) {
    Moment.BUILD_FAILED -> R.string.lc_q_build_failed
    Moment.BUILD_SLOW -> R.string.lc_q_build_slow
    Moment.PREVIEW_FAILED -> R.string.lc_q_preview_failed
    Moment.PUBLISH_FAILED -> R.string.lc_q_publish_failed
    Moment.SETTINGS_FEEDBACK -> R.string.lc_q_exit_settings
    Moment.DELETE_ACCOUNT -> R.string.lc_q_exit_delete
    else -> R.string.lc_q_return
}

/** The answer text per chip id (the ids are what the server stores; the text is only for the screen). */
@StringRes
fun chipRes(chip: String): Int = when (chip) {
    "broke" -> R.string.lc_o_broke
    "slow" -> R.string.lc_o_slow
    "wrong" -> R.string.lc_o_wrong
    "not_working" -> R.string.lc_r_not_working
    "forgot" -> R.string.lc_r_forgot
    "other_tool" -> R.string.lc_r_other_tool
    "busy" -> R.string.lc_r_busy
    "builds_fail" -> R.string.lc_x_builds_fail
    "hard_to_use" -> R.string.lc_x_hard_to_use
    "missing_feature" -> R.string.lc_x_missing_feature
    "limits" -> R.string.lc_x_limits
    "not_useful" -> R.string.lc_x_not_useful
    "privacy" -> R.string.lc_x_privacy
    else -> R.string.lc_o_other
}

/**
 * The one optional question, as a dialog over whatever screen the person is on. Draws nothing while the feature is off (the default).
 * [inApp] is false before sign-in and onboarding, so an automatic question never interrupts the first run. An exit question is the
 * exception: the one asked after account deletion comes up on the sign-in screen the person has just been returned to.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LifecycleDialogs(inApp: Boolean) {
    if (!LifecycleReporter.featureOn) return
    val context = LocalContext.current
    val prompt by RiskPrompts.pending.collectAsState()
    val p = prompt ?: return
    if (!inApp && !p.spec.isExit) return
    // Counted as shown only now that it is on screen (past sign-in and onboarding), not when it was queued.
    LaunchedEffect(p) { RiskPrompts.onShown(context, p) }
    var chosen by remember(p) { mutableStateOf<String?>(null) }
    var note by remember(p) { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = { RiskPrompts.dismiss(context) },
        title = { Text(stringResource(questionRes(p.spec.trigger))) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    p.spec.chips.forEach { c ->
                        FilterChip(selected = chosen == c, onClick = { chosen = c }, label = { Text(stringResource(chipRes(c))) })
                    }
                }
                OutlinedTextField(
                    value = note, onValueChange = { note = it.take(SignalPayload.NOTE_MAX) }, modifier = Modifier.fillMaxWidth(),
                    label = { Text(stringResource(R.string.lc_prompt_note_hint)) },
                )
            }
        },
        confirmButton = {
            TextButton(enabled = chosen != null, onClick = { chosen?.let { RiskPrompts.answer(context, it, note) } }) {
                Text(stringResource(R.string.lc_prompt_send))
            }
        },
        dismissButton = {
            Column {
                TextButton(onClick = { RiskPrompts.dismiss(context) }) { Text(stringResource(R.string.lc_prompt_not_now)) }
                TextButton(onClick = { RiskPrompts.never(context) }) { Text(stringResource(R.string.lc_prompt_never)) }
            }
        },
    )
}

/**
 * The one-time notice: a card at the bottom of the screen, not a dialog, so nothing is blocked and the app stays usable behind it.
 * Outside the EEA, UK and Switzerland it says what is sent and offers "Got it" / "Turn off"; inside them (or when the country is
 * unknown) nothing is sent until the person taps "Allow", and "Not now" leaves it off. Appears once, after sign-in, and only while
 * the feature is switched on.
 */
@Composable
fun LifecycleNotice(inApp: Boolean, modifier: Modifier = Modifier) {
    if (!LifecycleReporter.featureOn) return
    val consent by LifecycleReporter.consent.collectAsState()
    val done by LifecycleReporter.noticeDone.collectAsState()
    if (!LifecycleGate.shouldShowNotice(true, consent, done, inApp)) return
    val mustAllow = LifecycleReporter.needsAllow
    // Shown at least once: from here on, a phone outside the EEA, UK and Switzerland may send its daily record.
    LaunchedEffect(Unit) { LifecycleReporter.onNoticeShown() }
    // A non-focusable popup: it floats above the screen without taking focus or the back button, and touches outside it reach the app.
    val lift = with(LocalDensity.current) { 96.dp.roundToPx() }
    Popup(alignment = Alignment.BottomCenter, offset = IntOffset(0, -lift), properties = PopupProperties(focusable = false)) {
    Surface(
        modifier = modifier.padding(horizontal = 12.dp).fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = DarkSurfaceElevated,
        tonalElevation = 6.dp,
        shadowElevation = 6.dp,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(if (mustAllow) R.string.lc_consent_title else R.string.lc_settings_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary)
            Text(stringResource(if (mustAllow) R.string.lc_consent_body else R.string.lc_notice_body), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                if (mustAllow) {
                    TextButton(onClick = { LifecycleReporter.onNoticeDone() }) { Text(stringResource(R.string.lc_prompt_not_now)) }
                    TextButton(onClick = { LifecycleReporter.setConsent(true) }) { Text(stringResource(R.string.lc_consent_allow)) }
                } else {
                    TextButton(onClick = { LifecycleReporter.setConsent(false) }) { Text(stringResource(R.string.lc_notice_turn_off)) }
                    TextButton(onClick = { LifecycleReporter.onNoticeDone() }) { Text(stringResource(R.string.lc_notice_ok)) }
                }
            }
        }
    }
    }
}

/** The Account switch for the daily record and the questions: shown only while the feature is on. Placed inside the settings card. */
@Composable
fun LifecycleAccountSwitch() {
    if (!LifecycleReporter.featureOn) return
    val running by LifecycleReporter.activeFlow.collectAsState()
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.lc_settings_title), style = MaterialTheme.typography.bodyLarge, color = TextPrimary)
            Text(stringResource(R.string.lc_settings_subtitle), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked = running, onCheckedChange = { LifecycleReporter.setConsent(it) })
    }
    if (running) LifecycleDeleteSection()
    androidx.compose.material3.HorizontalDivider(color = com.kreativekoala.vibecoder.ui.theme.DarkBorder)
}

/**
 * "Delete my usage data": the install id (selectable, to copy or email us), a button, and a confirm step. On confirm the server deletes
 * everything held for that id and capture switches off on this phone (the switch above turns off with it). A failure changes nothing.
 * Shown only while capture is on, so it is hidden while the feature is off.
 */
@Composable
private fun LifecycleDeleteSection() {
    val installId = remember { LifecycleReporter.installId() } ?: return
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 8.dp)) {
        Text(stringResource(R.string.lifecycle_delete_subtitle), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
        SelectionContainer { Text(stringResource(R.string.lifecycle_delete_id, installId), style = MaterialTheme.typography.bodySmall, color = TextTertiary) }
        TextButton(onClick = { confirm = true }) { Text(stringResource(R.string.lifecycle_delete_title), color = MaterialTheme.colorScheme.error) }
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirm = false },
            title = { Text(stringResource(R.string.lifecycle_delete_confirm_title)) },
            text = { SelectionContainer { Text(stringResource(R.string.lifecycle_delete_confirm_body, installId)) } },
            confirmButton = {
                TextButton(enabled = !busy, onClick = {
                    busy = true
                    // The toast is posted from this coroutine, not from composition: on success the section leaves the screen (capture is off).
                    scope.launch(Dispatchers.IO) {
                        val out = LifecycleReporter.deleteMyData()
                        val msg = if (out == DeleteOutcome.DELETED) R.string.lifecycle_delete_done else R.string.lifecycle_delete_failed
                        val app = context.applicationContext
                        Handler(Looper.getMainLooper()).post { Toast.makeText(app, app.getString(msg), Toast.LENGTH_LONG).show() }
                        busy = false
                        confirm = false
                    }
                }) { Text(stringResource(R.string.lifecycle_delete_confirm_ok)) }
            },
            dismissButton = { TextButton(enabled = !busy, onClick = { confirm = false }) { Text(stringResource(R.string.lifecycle_delete_cancel)) } },
        )
    }
}
