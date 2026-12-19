package com.kreativekoala.vibecoder.ui.apps.autopilot

import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.Autopilot
import com.kreativekoala.vibecoder.data.model.AutopilotError
import com.kreativekoala.vibecoder.data.model.AutopilotGoal
import com.kreativekoala.vibecoder.data.model.AutopilotCredits
import com.kreativekoala.vibecoder.data.model.AutopilotOutOfCredits
import com.kreativekoala.vibecoder.data.model.AutopilotProposal
import com.kreativekoala.vibecoder.data.model.AutopilotProposalStatus
import com.kreativekoala.vibecoder.data.model.AutopilotResult
import com.kreativekoala.vibecoder.data.model.AutopilotRisk
import com.kreativekoala.vibecoder.data.model.AutopilotStatus
import com.kreativekoala.vibecoder.ui.theme.*
import kotlinx.coroutines.delay
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * "Autopilot" card on a project, for its creator (docs/AUTOPILOT.md): pick a goal; once a week one proposed change with its reason;
 * nothing changes until the creator approves; the change becomes a normal new version; one-tap undo; a week later the goal number
 * before and after, with an honest label. Hidden unless the server says Autopilot is available to this account (AUTOPILOT_ENABLED).
 * [onAppChanged] runs when an approved change landed or an undo finished, so the screen reloads the app.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun AutopilotSection(
    projectId: String,
    onAppChanged: () -> Unit,
    modifier: Modifier = Modifier,
    /** Opens the paywall. Used only while the server's Pro gate is on (Autopilot.proView). */
    onGetPro: () -> Unit = {},
    viewModel: AutopilotViewModel = hiltViewModel()
) {
    val c = viewModel.controller
    val ui by c.state.collectAsState()
    LaunchedEffect(projectId) { c.load(projectId) }
    val changed by c.appChanged.collectAsState()
    val onChanged by rememberUpdatedState(onAppChanged)
    LaunchedEffect(changed) { if (changed > 0) onChanged() }

    val s = ui.status ?: return
    // Everything about Pro is off unless the server's Pro gate is on: with pro_gate false or missing this is AutopilotProView.NONE.
    val pro = Autopilot.proView(s, ui.error)
    // Opened from an Autopilot notice: bring the card into view and mark it for a moment.
    val requester = remember { BringIntoViewRequester() }
    val linked by AutopilotLink.pending.collectAsState()
    var highlight by remember(projectId) { mutableStateOf(false) }
    LaunchedEffect(linked, projectId) {
        if (AutopilotLink.take(projectId)) {
            highlight = true
            delay(300) // let the screen lay out the sections below the hero first
            requester.bringIntoView()
            delay(2_500)
            highlight = false
        }
    }

    ui.confirmUndo?.let {
        AlertDialog(
            onDismissRequest = c::dismissUndo,
            text = { Text(stringResource(R.string.autopilot_undo_confirm)) },
            confirmButton = { TextButton(onClick = c::confirmUndo) { Text(stringResource(R.string.autopilot_undo_anyway), color = VibePurple) } },
            dismissButton = { TextButton(onClick = c::dismissUndo) { Text(stringResource(R.string.cancel), color = TextSecondary) } }
        )
    }

    Card(
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(if (highlight) 2.dp else 1.dp, if (highlight) VibePurple else DarkBorder),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant),
        modifier = modifier.fillMaxWidth().bringIntoViewRequester(requester)
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = androidx.compose.ui.Alignment.Top) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.autopilot_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary,
                        fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() })
                    Text(stringResource(R.string.autopilot_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                }
                if (s.enabled) {
                    OutlinedButton(onClick = c::turnOff, enabled = !ui.busy, shape = RoundedCornerShape(10.dp), contentPadding = PaddingValues(horizontal = 12.dp)) {
                        Text(stringResource(R.string.autopilot_turn_off), style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            pro.balance?.let { Balance(it) }

            GoalPicker(s, busy = ui.busy, onPick = c::setGoal)
            pro.ideaCost?.let {
                Text(pluralStringResource(R.plurals.autopilot_credits_idea_cost, it, it), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
            }

            if (!s.enabled) {
                when {
                    !s.published -> Text(stringResource(R.string.autopilot_error_not_published), style = MaterialTheme.typography.bodySmall, color = VibeOrange)
                    s.needsPro -> if (pro.out == null) Text(stringResource(R.string.autopilot_error_needs_pro), style = MaterialTheme.typography.bodySmall, color = VibeOrange)
                    else -> Button(onClick = c::turnOn, enabled = !ui.busy, colors = ButtonDefaults.buttonColors(containerColor = VibePurple), shape = RoundedCornerShape(10.dp)) {
                        Text(stringResource(R.string.autopilot_turn_on))
                    }
                }
            } else {
                Text(stringResource(R.string.autopilot_now, s.now[s.goal] ?: 0, stringResource(metricRes(s.goal))), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
                val cur = s.current
                if (cur == null) { if (!pro.hideWaiting) Text(stringResource(R.string.autopilot_waiting), style = MaterialTheme.typography.bodySmall, color = TextSecondary) }
                else Current(cur, busy = ui.busy, approveCost = pro.approveCost, onApprove = { c.approve(cur.id) }, onSkip = { c.skip(cur.id) }, onUndo = { c.undo(cur.id) })
            }

            pro.out?.let { OutOfCredits(it) }

            ui.error?.takeUnless { pro.hideError }?.let { e ->
                Text(stringResource(errorRes(e)), style = MaterialTheme.typography.bodySmall, color = VibeOrange,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            }

            if (pro.showBuyPro) {
                Button(onClick = onGetPro, colors = ButtonDefaults.buttonColors(containerColor = VibePurple), shape = RoundedCornerShape(10.dp)) {
                    Text(stringResource(R.string.upgrade_to_pro))
                }
            }
            AutopilotWinbackOffer(projectId = projectId, active = pro.offerSlot, winback = viewModel.winback, onPurchased = { c.load(projectId) })

            if (s.history.isNotEmpty()) History(s, busy = ui.busy, onUndo = c::undo)
        }
    }
}

/** "{left} credits left · resets {date}" (Pro gate on only). */
@Composable
private fun Balance(c: AutopilotCredits) {
    Text(pluralStringResource(R.plurals.autopilot_credits_left, c.left, c.left, shortDate(c.resetsAt)),
        style = MaterialTheme.typography.labelMedium, color = TextSecondary)
}

/** The plain explanation when the month's credits ran out (Pro gate on only). Undo and history stay usable in every state. */
@Composable
private fun OutOfCredits(o: AutopilotOutOfCredits) {
    val text = when (o) {
        is AutopilotOutOfCredits.Free -> pluralStringResource(R.plurals.autopilot_credits_out_free, o.grant, o.grant, shortDate(o.resetsAt)) + " " +
            pluralStringResource(R.plurals.autopilot_credits_pro_grant, o.proGrant, o.proGrant)
        is AutopilotOutOfCredits.Pro -> pluralStringResource(R.plurals.autopilot_credits_out_pro, o.grant, o.grant, shortDate(o.resetsAt))
    }
    Text(
        text, style = MaterialTheme.typography.bodySmall, color = TextPrimary,
        modifier = Modifier.fillMaxWidth().background(VibeOrange.copy(alpha = 0.12f), RoundedCornerShape(8.dp)).padding(10.dp)
            .semantics { liveRegion = LiveRegionMode.Polite }
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GoalPicker(s: AutopilotStatus, busy: Boolean, onPick: (AutopilotGoal) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.autopilot_goal_label), style = MaterialTheme.typography.labelMedium, color = TextTertiary)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            s.goals.forEach { g ->
                val selected = g == s.goal
                FilterChip(
                    selected = selected,
                    enabled = !busy,
                    onClick = { if (!selected) onPick(g) },
                    label = { Text(stringResource(goalRes(g))) },
                    colors = FilterChipDefaults.filterChipColors(
                        containerColor = DarkSurface, labelColor = TextSecondary,
                        selectedContainerColor = VibePurple.copy(alpha = 0.2f), selectedLabelColor = VibePurple
                    )
                )
            }
        }
    }
}

@Composable
private fun Current(p: AutopilotProposal, busy: Boolean, approveCost: Int?, onApprove: () -> Unit, onSkip: () -> Unit, onUndo: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(DarkSurface, RoundedCornerShape(10.dp)).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text("${stringResource(R.string.autopilot_proposal_title)} · ${stringResource(riskRes(p.risk))}", style = MaterialTheme.typography.labelMedium, color = TextTertiary)
        Text(p.changeText, style = MaterialTheme.typography.bodyLarge, color = TextPrimary, fontWeight = FontWeight.Medium)
        Text(stringResource(R.string.autopilot_why, p.reason), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        when (p.status) {
            AutopilotProposalStatus.PROPOSED -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onApprove, enabled = !busy, colors = ButtonDefaults.buttonColors(containerColor = VibePurple), shape = RoundedCornerShape(10.dp), modifier = Modifier.weight(1f, fill = false)) {
                        // Gate on: "Approve · 3 credits". Gate off: the label as before.
                        Text(approveCost?.let { pluralStringResource(R.plurals.autopilot_approve_cost, it, it) } ?: stringResource(R.string.autopilot_approve))
                    }
                    OutlinedButton(onClick = onSkip, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.autopilot_skip)) }
                }
                val note = stringResource(R.string.autopilot_approve_note)
                val expires = p.expiresAt?.let { stringResource(R.string.autopilot_expires, shortDate(it)) }
                Text(if (expires != null) "$note $expires" else note, style = MaterialTheme.typography.bodySmall, color = TextTertiary)
            }
            AutopilotProposalStatus.MAKING -> Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = VibePurple)
                Text(stringResource(R.string.autopilot_making), style = MaterialTheme.typography.bodySmall, color = TextPrimary,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            }
            AutopilotProposalStatus.MADE -> {
                p.madeAt?.let { Text(stringResource(R.string.autopilot_made, shortDate(it)), style = MaterialTheme.typography.bodySmall, color = SuccessGreen) }
                ResultLines(p)
                if (p.canUndo) OutlinedButton(onClick = onUndo, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.autopilot_undo)) }
            }
            else -> Unit
        }
    }
}

@Composable
private fun History(s: AutopilotStatus, busy: Boolean, onUndo: (String) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Text(
        (if (open) "▾ " else "▸ ") + stringResource(R.string.autopilot_history_title),
        style = MaterialTheme.typography.labelLarge, color = TextPrimary,
        modifier = Modifier.fillMaxWidth().clickable { open = !open }.padding(vertical = 4.dp)
    )
    if (!open) return
    s.history.forEachIndexed { i, p ->
        if (i > 0) HorizontalDivider(color = DarkBorder)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            val parts = buildList {
                if (p.createdAt.length >= 10) add(shortDate(p.createdAt))
                add(stringResource(statusRes(p.status)))
                if (p.status == AutopilotProposalStatus.REVERTED && p.revertedAt != null) add(stringResource(R.string.autopilot_reverted, shortDate(p.revertedAt)))
            }
            Text(parts.joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = TextTertiary)
            Text(p.changeText, style = MaterialTheme.typography.bodySmall, color = TextPrimary)
            if (p.status == AutopilotProposalStatus.FAILED) Text(stringResource(R.string.autopilot_failed), style = MaterialTheme.typography.bodySmall, color = VibeOrange)
            ResultLines(p)
            if (p.canUndo) OutlinedButton(onClick = { onUndo(p.id) }, enabled = !busy, shape = RoundedCornerShape(10.dp)) {
                Text(stringResource(R.string.autopilot_undo), style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
private fun ResultLines(p: AutopilotProposal) {
    val metric = stringResource(metricRes(p.goal))
    val locale = currentLocale()
    val line = when (val r = Autopilot.resultLine(p)) {
        AutopilotResult.None -> null
        is AutopilotResult.Pending -> stringResource(R.string.autopilot_result_pending, shortDate(r.date), metric)
        is AutopilotResult.TooFew -> stringResource(R.string.autopilot_result_too_few, metric, r.before, r.after)
        is AutopilotResult.Early -> stringResource(R.string.autopilot_result_early, metric, r.before, r.after, Autopilot.formatPercent(r.percent, locale))
        is AutopilotResult.Clear -> stringResource(R.string.autopilot_result_clear, metric, r.before, r.after, Autopilot.formatPercent(r.percent, locale))
    } ?: return
    Text(line, style = MaterialTheme.typography.bodySmall, color = TextPrimary)
    if (p.manualChange) Text(stringResource(R.string.autopilot_result_manual), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
}

@Composable
private fun currentLocale(): Locale = LocalConfiguration.current.locales.get(0) ?: Locale.getDefault()

/** "Dec 29" in the UI language, from a "yyyy-MM-dd..." string; the raw day when it does not parse. */
@Composable
internal fun shortDate(day: String, withYear: Boolean = false): String {
    val locale = currentLocale()
    return remember(day, locale, withYear) {
        runCatching {
            val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, if (withYear) "yMMMd" else "MMMd")
            LocalDate.parse(day.take(10)).format(DateTimeFormatter.ofPattern(pattern, locale))
        }.getOrDefault(day.take(10))
    }
}

@StringRes private fun goalRes(g: AutopilotGoal) = when (g) {
    AutopilotGoal.VISITORS -> R.string.autopilot_goal_visitors
    AutopilotGoal.SIGNUPS -> R.string.autopilot_goal_signups
    AutopilotGoal.RETURNING -> R.string.autopilot_goal_returning
}

@StringRes private fun metricRes(g: AutopilotGoal) = when (g) {
    AutopilotGoal.VISITORS -> R.string.autopilot_metric_visitors
    AutopilotGoal.SIGNUPS -> R.string.autopilot_metric_signups
    AutopilotGoal.RETURNING -> R.string.autopilot_metric_returning
}

@StringRes private fun riskRes(r: AutopilotRisk) = when (r) {
    AutopilotRisk.COPY -> R.string.autopilot_risk_copy
    AutopilotRisk.LAYOUT -> R.string.autopilot_risk_layout
    AutopilotRisk.FEATURE -> R.string.autopilot_risk_feature
}

@StringRes private fun statusRes(s: AutopilotProposalStatus) = when (s) {
    AutopilotProposalStatus.PROPOSED -> R.string.autopilot_status_proposed
    AutopilotProposalStatus.MAKING -> R.string.autopilot_status_making
    AutopilotProposalStatus.MADE -> R.string.autopilot_status_made
    AutopilotProposalStatus.SKIPPED -> R.string.autopilot_status_skipped
    AutopilotProposalStatus.EXPIRED -> R.string.autopilot_status_expired
    AutopilotProposalStatus.FAILED -> R.string.autopilot_status_failed
    AutopilotProposalStatus.REVERTED -> R.string.autopilot_status_reverted
    AutopilotProposalStatus.MEASURED -> R.string.autopilot_status_measured
}

@StringRes private fun errorRes(e: AutopilotError) = when (e) {
    AutopilotError.NOT_PUBLISHED -> R.string.autopilot_error_not_published
    AutopilotError.NO_SIGN_IN -> R.string.autopilot_error_no_sign_in
    AutopilotError.NEEDS_PRO -> R.string.autopilot_error_needs_pro
    // Only sent while the Pro gate is on, where the out-of-credits explanation replaces this line; a plain fallback otherwise.
    AutopilotError.NO_CREDITS -> R.string.autopilot_error_generic
    AutopilotError.LATER_CHANGES -> R.string.autopilot_error_later_changes
    AutopilotError.EXPIRED -> R.string.autopilot_error_expired
    AutopilotError.NOT_OPEN -> R.string.autopilot_error_not_open
    AutopilotError.CANNOT_UNDO -> R.string.autopilot_error_cannot_undo
    AutopilotError.REVERT_FAILED -> R.string.autopilot_error_revert_failed
    AutopilotError.GENERIC -> R.string.autopilot_error_generic
}
