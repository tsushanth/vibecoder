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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.lifecycle.ConsentState
import com.kreativekoala.vibecoder.lifecycle.LifecycleGate
import com.kreativekoala.vibecoder.lifecycle.LifecycleReporter
import com.kreativekoala.vibecoder.lifecycle.Moment
import com.kreativekoala.vibecoder.lifecycle.RiskPrompts
import com.kreativekoala.vibecoder.lifecycle.SignalPayload
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.TextTertiary

/** The question text per moment. Every string is a resource, in every shipped language. */
@StringRes
fun questionRes(trigger: String): Int = when (trigger) {
    Moment.BUILD_FAILED -> R.string.lc_q_build_failed
    Moment.BUILD_SLOW -> R.string.lc_q_build_slow
    Moment.PREVIEW_FAILED -> R.string.lc_q_preview_failed
    Moment.PUBLISH_FAILED -> R.string.lc_q_publish_failed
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
    else -> R.string.lc_o_other
}

/**
 * The consent question and the one optional question, as dialogs over whatever screen the person is on. Draws nothing while the
 * feature is off (the default). [inApp] is false before sign-in and onboarding, so neither dialog interrupts the first run.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LifecycleDialogs(inApp: Boolean) {
    if (!LifecycleReporter.featureOn || !inApp) return
    val context = LocalContext.current
    val consent by LifecycleReporter.consent.collectAsState()

    if (LifecycleGate.shouldAskConsent(LifecycleReporter.featureOn, consent, inApp)) {
        AlertDialog(
            onDismissRequest = {},
            title = { Text(stringResource(R.string.lc_consent_title)) },
            text = { Column(Modifier.verticalScroll(rememberScrollState())) { Text(stringResource(R.string.lc_consent_body)) } },
            confirmButton = { TextButton(onClick = { LifecycleReporter.setConsent(true) }) { Text(stringResource(R.string.lc_consent_allow)) } },
            dismissButton = { TextButton(onClick = { LifecycleReporter.setConsent(false) }) { Text(stringResource(R.string.lc_consent_decline)) } },
        )
        return
    }

    val prompt by RiskPrompts.pending.collectAsState()
    val p = prompt ?: return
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

/** The Account switch for the daily record and the questions: shown only while the feature is on. Placed inside the settings card. */
@Composable
fun LifecycleAccountSwitch() {
    if (!LifecycleReporter.featureOn) return
    val consent by LifecycleReporter.consent.collectAsState()
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.lc_settings_title), style = MaterialTheme.typography.bodyLarge, color = TextPrimary)
            Text(stringResource(R.string.lc_settings_subtitle), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked = consent == ConsentState.GRANTED, onCheckedChange = { LifecycleReporter.setConsent(it) })
    }
    androidx.compose.material3.HorizontalDivider(color = com.kreativekoala.vibecoder.ui.theme.DarkBorder)
}
