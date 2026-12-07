package com.kreativekoala.vibecoder.ui.apps.data

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.WindowManager
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * "Collected data" card on a project: what people sent to the published app, for its creator only. Read-only apart from deleting a row
 * (or, for an inbox table, everything one person sent). Closed until opened; the card hides itself when the server has no data view for the
 * app. Every cell is drawn as plain text. While rows are on screen the window blocks screenshots, because they hold other people's entries.
 */
@Composable
fun DataSection(projectId: String, modifier: Modifier = Modifier, viewModel: DataViewModel = hiltViewModel()) {
    val c = viewModel.controller
    val s by c.state.collectAsState()
    var expanded by rememberSaveable(projectId) { mutableStateOf(false) }
    LaunchedEffect(projectId) { c.peek(projectId) }
    // opening the card is the read the server counts; closing and opening it again reads again
    LaunchedEffect(projectId, expanded) { if (expanded) c.load(projectId, force = true) }
    SecureWindowEffect(enabled = expanded && s.viewing != null)

    // nothing to show until the peek says there is: no card on projects without a data view
    if (s.load == DataLoad.HIDDEN || s.load == DataLoad.IDLE) return

    DataCard(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.app_data_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary, fontWeight = FontWeight.SemiBold)
                Text(stringResource(R.string.app_data_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            }
            TextButton(onClick = { expanded = !expanded }) {
                Text(stringResource(if (expanded) R.string.app_data_hide else R.string.app_data_show), color = VibePurple)
            }
        }
        if (!expanded) return@DataCard

        when (s.load) {
            DataLoad.IDLE, DataLoad.PEEKED, DataLoad.LOADING -> if (s.tables.isEmpty()) Text(stringResource(R.string.app_data_loading), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            DataLoad.ERROR -> {
                s.error?.let { Text(errorText(it), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                if (s.error != DataError.UNAUTHORIZED) {
                    OutlinedButton(onClick = { c.retry() }, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.app_data_retry)) }
                }
            }
            else -> Unit
        }
        if (s.load != DataLoad.READY && s.tables.isEmpty()) return@DataCard

        if (s.available.size > 1) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                s.available.forEach { a ->
                    val label = stringResource(if (a == "preview") R.string.app_data_target_preview else R.string.app_data_target_published)
                    if (a == s.target) Button(onClick = {}, colors = ButtonDefaults.buttonColors(containerColor = VibePurple), shape = RoundedCornerShape(10.dp)) { Text(label) }
                    else OutlinedButton(onClick = { c.switchTarget(a) }, shape = RoundedCornerShape(10.dp)) { Text(label) }
                }
            }
        }
        if (s.load == DataLoad.READY && s.tables.isEmpty()) {
            Text(stringResource(R.string.app_data_empty), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        }
        s.note?.let {
            Text(stringResource(if (it == DataNote.PERSON_DELETED) R.string.app_data_person_deleted else R.string.app_data_row_deleted), style = MaterialTheme.typography.labelMedium, color = VibeGreen)
        }
        s.error?.let { if (s.load == DataLoad.READY) Text(errorText(it), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }

        s.tables.forEach { t ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(t.name, color = TextPrimary, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                        Text(
                            stringResource(R.string.app_data_table_line, accessLabel(t.access), t.rows.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()),
                            style = MaterialTheme.typography.labelSmall, color = TextTertiary
                        )
                    }
                    if (t.viewable) {
                        if (s.viewing == t.name) TextButton(onClick = { c.closeTable() }) { Text(stringResource(R.string.app_data_close), color = VibePurple) }
                        else OutlinedButton(onClick = { c.viewTable(t.name) }, enabled = !s.busy, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.app_data_view)) }
                    }
                }
                if (!t.viewable) Text(stringResource(R.string.app_data_not_shown), style = MaterialTheme.typography.labelSmall, color = TextSecondary)
                if (s.viewing == t.name) RowsView(t, s, c)
            }
        }
    }

    s.confirming?.let { p ->
        AlertDialog(
            onDismissRequest = { c.cancelDelete() },
            title = { Text(stringResource(if (p.person) R.string.app_data_delete_person_title else R.string.app_data_delete_row_title)) },
            text = { Text(stringResource(if (p.person) R.string.app_data_delete_person_message else R.string.app_data_delete_row_message)) },
            confirmButton = {
                TextButton(onClick = { c.confirmDelete() }, enabled = !s.busy) {
                    Text(stringResource(R.string.app_data_delete), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { c.cancelDelete() }) { Text(stringResource(R.string.cancel)) } },
            containerColor = DarkSurfaceVariant
        )
    }
}

@Composable
private fun RowsView(table: DataTable, s: DataViewState, c: DataViewController) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when {
            s.rowsError != null -> {
                Text(errorText(s.rowsError), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                OutlinedButton(onClick = { c.retryRows() }, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.app_data_retry)) }
            }
            s.rowsLoading && s.rows.isEmpty() -> Text(stringResource(R.string.app_data_loading), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            s.rows.isEmpty() -> Text(stringResource(R.string.app_data_no_rows), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        }
        s.rows.forEach { row ->
            Card(
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, DarkBorder),
                colors = CardDefaults.cardColors(containerColor = DarkSurface),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    row.cells.forEach { (name, text) ->
                        // a label and a value, both plain text: nothing a person typed is turned into a link or markup
                        Column {
                            Text(columnLabel(name), style = MaterialTheme.typography.labelSmall, color = TextTertiary)
                            Text(text, style = MaterialTheme.typography.bodySmall, color = TextPrimary)
                        }
                    }
                    row.id?.let { id ->
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            TextButton(onClick = { c.askDelete(id, person = false) }, enabled = !s.busy) {
                                Text(stringResource(R.string.app_data_delete), color = MaterialTheme.colorScheme.error)
                            }
                            if (table.people) {
                                TextButton(onClick = { c.askDelete(id, person = true) }, enabled = !s.busy) {
                                    Text(stringResource(R.string.app_data_delete_person), color = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
        if (s.rows.isNotEmpty() || s.page > 0) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { c.previousPage() }, enabled = s.page > 0 && !s.rowsLoading, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.app_data_previous)) }
                Text(stringResource(R.string.app_data_page, s.page + 1), style = MaterialTheme.typography.labelMedium, color = TextSecondary)
                OutlinedButton(onClick = { c.nextPage() }, enabled = s.hasMore && !s.rowsLoading, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.app_data_next)) }
            }
        }
        Text(stringResource(R.string.app_data_cut_note), style = MaterialTheme.typography.labelSmall, color = TextTertiary)
    }
}

@Composable
private fun DataCard(modifier: Modifier, content: @Composable ColumnScope.() -> Unit) {
    Card(
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, DarkBorder),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
}

@Composable
private fun columnLabel(name: String) = when (name) {
    "submitter" -> stringResource(R.string.app_data_submitter)
    "created_at" -> stringResource(R.string.app_data_created_at)
    else -> name
}

@Composable
private fun accessLabel(access: String) = stringResource(
    when (access) {
        "public_read" -> R.string.app_data_access_public_read
        "authenticated" -> R.string.app_data_access_authenticated
        "private" -> R.string.app_data_access_private
        "inbox" -> R.string.app_data_access_inbox
        else -> R.string.app_data_access_owner
    }
)

@Composable
private fun errorText(e: DataError) = stringResource(
    when (e) {
        DataError.UNAUTHORIZED -> R.string.app_data_error_unauthorized
        DataError.FORBIDDEN -> R.string.app_data_error_forbidden
        DataError.RATE_LIMITED -> R.string.app_data_error_rate_limited
        DataError.TOO_LARGE -> R.string.app_data_error_too_large
        DataError.NETWORK -> R.string.app_data_error_network
        DataError.OTHER -> R.string.app_data_error_other
    }
)

/** Blocks screenshots, screen recording and the recents thumbnail of this window while [enabled], and restores it after. */
@Composable
private fun SecureWindowEffect(enabled: Boolean) {
    val activity = LocalContext.current.findActivity()
    DisposableEffect(activity, enabled) {
        val window = activity?.window
        val hadFlag = window != null && (window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
        if (enabled && window != null && !hadFlag) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { if (enabled && window != null && !hadFlag) window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
