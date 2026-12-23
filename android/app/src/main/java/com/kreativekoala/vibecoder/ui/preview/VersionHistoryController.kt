package com.kreativekoala.vibecoder.ui.preview

import com.kreativekoala.vibecoder.data.model.AppVersion
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the version history sheet shows. [failure] is set when the list or a restore did not work (the screen says so once). */
data class VersionHistoryState(
    val open: Boolean = false,
    val versions: List<AppVersion> = emptyList(),
    val isLoading: Boolean = false,
    val isReverting: Boolean = false,
    val failure: Failure? = null,
) {
    enum class Failure { LOAD, RESTORE }
}

/**
 * The version chip's history for a screen that has no history of its own (the preview right after a build, on the Create tab).
 * The project page keeps its own. [fetch] lists the versions; [revert] restores one and gives back the app's files (base64 zip),
 * or null when the server did not; [onRestored] then puts that version on screen with the new version count.
 */
class VersionHistoryController(
    private val scope: CoroutineScope,
    private val fetch: suspend (projectId: String) -> List<AppVersion>,
    private val revert: suspend (projectId: String, sha: String) -> String?,
    private val onRestored: suspend (bundle: String, versionCount: Int) -> Unit,
    /** The list was shown with this many versions: the chip shows the same number. Not called for an empty list. */
    private val onLoaded: (versionCount: Int) -> Unit = {},
) {
    private val _state = MutableStateFlow(VersionHistoryState())
    val state: StateFlow<VersionHistoryState> = _state.asStateFlow()

    fun open(projectId: String?) {
        if (projectId == null) return
        _state.update { it.copy(open = true, isLoading = true, failure = null) }
        scope.launch {
            try {
                val versions = fetch(projectId)
                _state.update { it.copy(versions = versions, isLoading = false) }
                if (versions.isNotEmpty()) onLoaded(versions.size)
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                _state.update { it.copy(isLoading = false, failure = VersionHistoryState.Failure.LOAD) }
            }
        }
    }

    fun dismiss() = _state.update { it.copy(open = false) }

    fun failureShown() = _state.update { it.copy(failure = null) }

    fun use(projectId: String?, sha: String) {
        if (projectId == null || _state.value.isReverting) return
        _state.update { it.copy(isReverting = true, failure = null) }
        scope.launch {
            try {
                val bundle = revert(projectId, sha)
                if (bundle == null) {
                    _state.update { it.copy(isReverting = false, failure = VersionHistoryState.Failure.RESTORE) }
                    return@launch
                }
                val versions = try { fetch(projectId) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
                val count = versions?.size ?: (_state.value.versions.size + 1)
                onRestored(bundle, count)
                _state.update { it.copy(open = false, isReverting = false, versions = versions ?: it.versions) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                _state.update { it.copy(isReverting = false, failure = VersionHistoryState.Failure.RESTORE) }
            }
        }
    }
}
