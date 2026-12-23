package com.kreativekoala.vibecoder.ui.report

import android.widget.Toast
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.ContentReportRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.ui.theme.DarkSurfaceVariant
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.TextSecondary
import com.kreativekoala.vibecoder.ui.theme.VibePurple
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Report of AI-made content (Google Play's AI-Generated Content policy: people can report or flag offensive output). Shown from
 * the build preview (Create and the project page), Browse cards and the Browse preview. Sends the project, one reason and an
 * optional note to POST api/reports; works signed in or not.
 */
object ContentReport {
    /** Server reason ids (backend/routes/reports.routes.js REPORT_REASONS), in the order shown. */
    val REASONS: List<Pair<String, Int>> = listOf(
        "offensive" to R.string.report_reason_offensive,
        "sexual" to R.string.report_reason_sexual,
        "violent" to R.string.report_reason_violent,
        "illegal" to R.string.report_reason_illegal,
        "impersonation" to R.string.report_reason_impersonation,
        "other" to R.string.report_reason_other,
    )
    const val NOTE_MAX = 1000
    const val SURFACE_PREVIEW = "preview"
    const val SURFACE_PROJECT = "project"
    const val SURFACE_BROWSE = "browse"
    const val SURFACE_BROWSE_PREVIEW = "browse_preview"

    /** The request as sent: a blank note is left out, a long one cut to [NOTE_MAX] characters. */
    fun request(projectId: String, reason: String, note: String, surface: String): ContentReportRequest =
        ContentReportRequest(projectId = projectId, reason = reason, note = note.trim().take(NOTE_MAX).ifBlank { null }, surface = surface)
}

sealed class ReportState {
    data object Idle : ReportState()
    data object Sending : ReportState()
    data object Sent : ReportState()
    data class Failed(@StringRes val message: Int) : ReportState()
}

@HiltViewModel
class ReportViewModel @Inject constructor(private val api: VibeBuildApi) : ViewModel() {
    private val _state = MutableStateFlow<ReportState>(ReportState.Idle)
    val state: StateFlow<ReportState> = _state.asStateFlow()

    fun reset() { _state.value = ReportState.Idle }

    fun send(projectId: String, reason: String, note: String, surface: String) {
        if (_state.value == ReportState.Sending) return
        _state.value = ReportState.Sending
        viewModelScope.launch {
            _state.value = try {
                val r = api.reportContent(ContentReport.request(projectId, reason, note, surface))
                if (r.success) ReportState.Sent else ReportState.Failed(R.string.report_failed)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ReportState.Failed(R.string.report_failed)
            }
        }
    }
}

/** The Report dialog for [projectId]. Closes itself with a short "thanks" once the report is received. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReportContentDialog(
    projectId: String,
    surface: String,
    onDismiss: () -> Unit,
    viewModel: ReportViewModel = hiltViewModel(key = "report:$projectId:$surface"),
) {
    val context = LocalContext.current
    val state by viewModel.state.collectAsState()
    var reason by remember(projectId) { mutableStateOf<String?>(null) }
    var note by remember(projectId) { mutableStateOf("") }
    LaunchedEffect(projectId) { viewModel.reset() }
    val sentText = stringResource(R.string.report_sent)
    LaunchedEffect(state) {
        if (state == ReportState.Sent) {
            Toast.makeText(context, sentText, Toast.LENGTH_LONG).show()
            viewModel.reset()
            onDismiss()
        }
    }
    val sending = state == ReportState.Sending
    AlertDialog(
        onDismissRequest = { if (!sending) onDismiss() },
        modifier = Modifier.testTag(REPORT_DIALOG_TAG),
        containerColor = DarkSurfaceVariant,
        title = { Text(stringResource(R.string.report_title), color = TextPrimary) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.report_message), color = TextSecondary, style = MaterialTheme.typography.bodyMedium)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ContentReport.REASONS.forEach { (id, label) ->
                        FilterChip(
                            selected = reason == id,
                            onClick = { reason = id },
                            enabled = !sending,
                            label = { Text(stringResource(label)) },
                            colors = FilterChipDefaults.filterChipColors(
                                labelColor = TextSecondary,
                                selectedContainerColor = VibePurple.copy(alpha = 0.25f),
                                selectedLabelColor = TextPrimary
                            )
                        )
                    }
                }
                OutlinedTextField(
                    value = note,
                    onValueChange = { note = it.take(ContentReport.NOTE_MAX) },
                    enabled = !sending,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(stringResource(R.string.report_note_hint)) },
                    minLines = 2,
                    maxLines = 5
                )
                (state as? ReportState.Failed)?.let { Text(stringResource(it.message), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = {
            TextButton(enabled = reason != null && !sending, onClick = { reason?.let { viewModel.send(projectId, it, note, surface) } }) {
                Text(stringResource(R.string.report_send), color = if (reason != null && !sending) VibePurple else TextSecondary)
            }
        },
        dismissButton = {
            TextButton(enabled = !sending, onClick = onDismiss) { Text(stringResource(R.string.cancel), color = TextSecondary) }
        },
    )
}

const val REPORT_DIALOG_TAG = "report_dialog"
