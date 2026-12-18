package com.kreativekoala.vibecoder.ui.apps.autopilot

import com.kreativekoala.vibecoder.data.model.Autopilot
import com.kreativekoala.vibecoder.data.model.AutopilotError
import com.kreativekoala.vibecoder.data.model.AutopilotGoal
import com.kreativekoala.vibecoder.data.model.AutopilotProposalStatus
import com.kreativekoala.vibecoder.data.model.AutopilotStatus
import com.kreativekoala.vibecoder.data.repository.AutopilotApi
import com.kreativekoala.vibecoder.data.repository.AutopilotCall
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AutopilotUi(
    /** Null while loading and whenever the card is hidden (off for this account, not the creator, or the first load failed). */
    val status: AutopilotStatus? = null,
    val busy: Boolean = false,
    val error: AutopilotError? = null,
    /** A proposal whose undo would also remove later changes: the card asks before repeating with confirm. */
    val confirmUndo: String? = null
)

/**
 * The Autopilot card's state machine, kept apart from Compose and Hilt so it can be tested with a fake [AutopilotApi]. Mirrors
 * web/src/components/project/AutopilotCard.tsx: load (hidden on 401/403/404/503 and on available:false), poll every 4 s while a change
 * is being made, act and reload, ask before an undo that also removes later changes. [appChanged] counts the times the app itself
 * changed (an approved change landed or an undo finished), so the project screen reloads its preview.
 */
class AutopilotController(
    private val api: AutopilotApi,
    private val scope: CoroutineScope,
    private val lang: () -> String,
    private val pollMs: Long = Autopilot.POLL_MS
) {
    private val _state = MutableStateFlow(AutopilotUi())
    val state: StateFlow<AutopilotUi> = _state.asStateFlow()
    private val _appChanged = MutableStateFlow(0)
    val appChanged: StateFlow<Int> = _appChanged.asStateFlow()

    private var projectId: String? = null
    private var lastStatus: AutopilotProposalStatus? = null
    private var loadJob: Job? = null
    private var pollJob: Job? = null

    fun load(projectId: String) {
        if (this.projectId != projectId) { _state.value = AutopilotUi(); lastStatus = null }
        this.projectId = projectId
        loadJob?.cancel()
        loadJob = scope.launch { refresh() }
    }

    private suspend fun refresh() {
        val id = projectId ?: return
        when (val r = api.status(id)) {
            is AutopilotCall.Ok -> apply(r.value)
            AutopilotCall.Hidden -> apply(null)
            // A failed reload keeps what the card shows; a failed first load keeps the card hidden (as on the web).
            is AutopilotCall.Failed -> Unit
        }
    }

    private fun apply(s: AutopilotStatus?) {
        val st = s?.latestStatus
        if (lastStatus == AutopilotProposalStatus.MAKING && st != AutopilotProposalStatus.MAKING) _appChanged.update { it + 1 }
        lastStatus = st
        _state.update { it.copy(status = s) }
        if (s?.shouldPoll == true) startPolling() else { pollJob?.cancel(); pollJob = null }
    }

    private fun startPolling() {
        if (pollJob?.isActive == true) return
        pollJob = scope.launch {
            while (true) {
                delay(pollMs)
                refresh()
                if (_state.value.status?.shouldPoll != true) break
            }
        }
    }

    private fun act(block: suspend (String) -> AutopilotCall<Unit>) {
        val id = projectId ?: return
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        scope.launch {
            val r = block(id)
            if (r is AutopilotCall.Failed) _state.update { it.copy(error = AutopilotError.of(r.code)) }
            refresh()
            _state.update { it.copy(busy = false) }
        }
    }

    fun setGoal(goal: AutopilotGoal) = act({ api.configure(it, enabled = null, goal = goal.wire, lang = lang()) })

    fun turnOn() {
        val goal = _state.value.status?.goal ?: AutopilotGoal.VISITORS
        act({ api.configure(it, enabled = true, goal = goal.wire, lang = lang()) })
    }

    fun turnOff() = act({ api.configure(it, enabled = false, goal = null, lang = null) })

    fun approve(proposalId: String) = act({ api.approve(it, proposalId) })

    fun skip(proposalId: String) = act({ api.skip(it, proposalId) })

    fun undo(proposalId: String) = undo(proposalId, confirm = false)

    fun confirmUndo() {
        val pid = _state.value.confirmUndo ?: return
        _state.update { it.copy(confirmUndo = null) }
        undo(pid, confirm = true)
    }

    fun dismissUndo() = _state.update { it.copy(confirmUndo = null) }

    private fun undo(proposalId: String, confirm: Boolean) {
        val id = projectId ?: return
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        scope.launch {
            when (val r = api.undo(id, proposalId, confirm)) {
                is AutopilotCall.Ok -> { refresh(); _appChanged.update { it + 1 } }
                is AutopilotCall.Failed ->
                    if (!confirm && r.code == AutopilotError.LATER_CHANGES.code) _state.update { it.copy(confirmUndo = proposalId) }
                    else { _state.update { it.copy(error = AutopilotError.of(r.code)) }; refresh() }
                AutopilotCall.Hidden -> refresh()
            }
            _state.update { it.copy(busy = false) }
        }
    }
}
