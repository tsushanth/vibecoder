package com.kreativekoala.vibecoder.ui.create

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.ChangePlanRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.util.ParityFlags
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject

sealed class ChangePlanState {
    data object Idle : ChangePlanState()
    data class Planning(val words: String) : ChangePlanState()
    data class Ready(val words: String, val summary: String, val steps: List<String>) : ChangePlanState()
}

/** Plan first for a long typed change. Plain class so it can be unit-tested; [fetch] returns null on any refusal or failure. */
class ChangePlanController(
    private val scope: CoroutineScope,
    private val enabled: () -> Boolean = { ParityFlags.PLAN_EDIT },
    private val fetch: suspend (projectId: String, words: String) -> Pair<String, List<String>>?
) {
    private val _state = MutableStateFlow<ChangePlanState>(ChangePlanState.Idle)
    val state: StateFlow<ChangePlanState> = _state

    /** Either shows the plan, or hands the change straight to [direct] (short, from a chip, no project yet, or no plan came back). */
    fun submit(projectId: String?, words: String, via: String?, direct: (String, String?) -> Unit) {
        if (_state.value != ChangePlanState.Idle) return
        if (!enabled() || projectId == null || via != null || !PlanPolicy.shouldPlanChange(words)) { direct(words, via); return }
        _state.value = ChangePlanState.Planning(words)
        scope.launch {
            val plan = fetch(projectId, words)
            if (_state.value !is ChangePlanState.Planning) return@launch
            if (plan == null || plan.second.isEmpty()) { _state.value = ChangePlanState.Idle; direct(words, null) }
            else _state.value = ChangePlanState.Ready(words, plan.first, plan.second)
        }
    }

    fun go(steps: List<String>, direct: (String, String?) -> Unit) {
        val s = _state.value as? ChangePlanState.Ready ?: return
        _state.value = ChangePlanState.Idle
        direct(PlanPolicy.changeWithPlan(s.words, steps), null)
    }

    fun skip(direct: (String, String?) -> Unit) {
        val words = when (val s = _state.value) { is ChangePlanState.Ready -> s.words; is ChangePlanState.Planning -> s.words; else -> return }
        _state.value = ChangePlanState.Idle
        direct(words, null)
    }

    /** Cancel: nothing is sent. Returns the words so the caller can put them back in the box. */
    fun cancel(): String? {
        val words = (_state.value as? ChangePlanState.Ready)?.words
        _state.value = ChangePlanState.Idle
        return words
    }
}

@HiltViewModel
class ChangePlanViewModel @Inject constructor(api: VibeBuildApi, auth: AuthRepository) : ViewModel() {
    val controller = ChangePlanController(viewModelScope, fetch = fetch@{ projectId, words ->
        val userId = auth.currentUser?.uid ?: return@fetch null
        try {
            withTimeoutOrNull(15_000) {
                val p = api.changePlan(projectId, ChangePlanRequest(userId, words)).plan
                val steps = p?.steps.orEmpty().map { it.trim().take(PlanPolicy.MAX_STEP) }.filter { it.isNotEmpty() }.take(6)
                if (p?.summary.isNullOrBlank() || steps.isEmpty()) null else p!!.summary!!.trim() to steps
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
    })
}

/**
 * Wraps a change callback: a long typed change first shows its plan in a dialog (edit or remove steps, make it with them, without
 * them, or cancel). Anything else goes straight through. [onCancelled] gets the words back to put in the box.
 */
@Composable
fun rememberChangePlanGate(
    projectId: String?,
    onTweak: (String, String?) -> Unit,
    onCancelled: (String) -> Unit = {},
    viewModel: ChangePlanViewModel = hiltViewModel()
): (String, String?) -> Unit {
    val c = viewModel.controller
    val s by c.state.collectAsState()
    val latest by rememberUpdatedState(onTweak)
    when (val st = s) {
        is ChangePlanState.Planning -> Dialog(onDismissRequest = { c.skip(latest) }) {
            Surface(shape = RoundedCornerShape(16.dp), color = DarkSurfaceVariant) {
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        CircularProgressIndicator(color = VibePurple, modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text(stringResource(R.string.change_plan_thinking), color = TextPrimary)
                    }
                    TextButton(onClick = { c.skip(latest) }) { Text(stringResource(R.string.change_plan_direct), color = VibePurple) }
                }
            }
        }
        is ChangePlanState.Ready -> Dialog(onDismissRequest = { c.cancel()?.let(onCancelled) }) {
            Surface(shape = RoundedCornerShape(16.dp), color = DarkSurfaceVariant) {
                Column(Modifier.padding(20.dp).verticalScroll(rememberScrollState())) {
                    ChangePlanEditor(st.summary, st.steps, onGo = { c.go(it, latest) }, onDirect = { c.skip(latest) }, onCancel = { c.cancel()?.let(onCancelled) })
                }
            }
        }
        ChangePlanState.Idle -> Unit
    }
    return remember(projectId, c) { { words: String, via: String? -> c.submit(projectId, words, via, latest) } }
}
