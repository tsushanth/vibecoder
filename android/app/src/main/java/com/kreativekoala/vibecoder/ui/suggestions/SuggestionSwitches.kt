package com.kreativekoala.vibecoder.ui.suggestions

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.SuggestionRepository
import com.kreativekoala.vibecoder.ui.theme.DarkBorder
import com.kreativekoala.vibecoder.ui.theme.DarkSurfaceVariant
import com.kreativekoala.vibecoder.ui.theme.ErrorRed
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.TextTertiary
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * A switch as the screen shows it. [enabled] null means "not known": the row is left out (the server has no setting yet, or it could not be read),
 * so the screen is as it was before the feature.
 */
data class SwitchState(
    val enabled: Boolean? = null,
    /** Project switch only: the account switch is off, which wins over this one. */
    val accountOff: Boolean = false,
    val saving: Boolean = false,
    val failed: Boolean = false
)

@HiltViewModel
class SuggestionSwitchViewModel @Inject constructor(private val repo: SuggestionRepository) : ViewModel() {
    private val _account = MutableStateFlow(SwitchState())
    val account: StateFlow<SwitchState> = _account.asStateFlow()
    private val _project = MutableStateFlow(SwitchState())
    val project: StateFlow<SwitchState> = _project.asStateFlow()

    fun loadAccount() {
        viewModelScope.launch { _account.update { SwitchState(enabled = repo.account()) } }
    }

    fun loadProject(projectId: String) {
        viewModelScope.launch {
            val s = repo.project(projectId)
            _project.update { if (s == null) SwitchState() else SwitchState(enabled = s.enabled, accountOff = !s.accountEnabled) }
        }
    }

    fun setAccount(on: Boolean) {
        val before = _account.value.enabled ?: return
        if (_account.value.saving) return
        _account.update { it.copy(enabled = on, saving = true, failed = false) }
        viewModelScope.launch {
            val saved = repo.saveAccount(on)
            // Not saved: back to what it was, and the row says so.
            _account.update { if (saved == null) it.copy(enabled = before, saving = false, failed = true) else it.copy(enabled = saved, saving = false) }
        }
    }

    fun setProject(projectId: String, on: Boolean) {
        val before = _project.value.enabled ?: return
        if (_project.value.saving) return
        _project.update { it.copy(enabled = on, saving = true, failed = false) }
        viewModelScope.launch {
            val saved = repo.saveProject(projectId, on)
            _project.update { if (saved == null) it.copy(enabled = before, saving = false, failed = true) else it.copy(enabled = saved, saving = false) }
        }
    }
}

@Composable
private fun SwitchRow(title: String, subtitle: String, state: SwitchState, onChange: (Boolean) -> Unit, note: String? = null) {
    val on = state.enabled ?: return
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyLarge, color = TextPrimary)
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = TextTertiary)
            }
            Spacer(Modifier.width(12.dp))
            Switch(checked = on, onCheckedChange = onChange, enabled = !state.saving)
        }
        if (note != null) {
            Spacer(Modifier.height(6.dp))
            Text(note, style = MaterialTheme.typography.bodySmall, color = TextTertiary)
        }
        if (state.failed) {
            Spacer(Modifier.height(6.dp))
            Text(stringResource(R.string.nsug_save_failed), style = MaterialTheme.typography.bodySmall, color = ErrorRed)
        }
    }
}

/** The account switch, as one row (with its divider below) to place inside a settings card. Shows nothing until the server has the setting. */
@Composable
fun SuggestionAccountSwitch(viewModel: SuggestionSwitchViewModel = hiltViewModel()) {
    val state by viewModel.account.collectAsState()
    LaunchedEffect(Unit) { viewModel.loadAccount() }
    if (state.enabled == null) return
    SwitchRow(stringResource(R.string.nsug_settings_title), stringResource(R.string.nsug_settings_subtitle), state, viewModel::setAccount)
    HorizontalDivider(color = DarkBorder)
}

/** One app's switch, as its own card on the app's screen. Shows nothing until the server has the setting. */
@Composable
fun SuggestionProjectSwitch(projectId: String, viewModel: SuggestionSwitchViewModel = hiltViewModel()) {
    val state by viewModel.project.collectAsState()
    LaunchedEffect(projectId) { viewModel.loadProject(projectId) }
    if (state.enabled == null) return
    Card(
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, DarkBorder),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant),
        modifier = Modifier.fillMaxWidth()
    ) {
        SwitchRow(
            stringResource(R.string.nsug_project_title), stringResource(R.string.nsug_project_subtitle), state,
            { viewModel.setProject(projectId, it) },
            note = if (state.accountOff) stringResource(R.string.nsug_project_off_account) else null
        )
    }
}
