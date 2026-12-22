package com.kreativekoala.vibecoder.ui.apps.code

import android.content.ContentResolver
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.repository.CodeApi
import com.kreativekoala.vibecoder.data.repository.CodeFailure
import com.kreativekoala.vibecoder.data.repository.CodeListing
import com.kreativekoala.vibecoder.data.repository.CodeRepository
import com.kreativekoala.vibecoder.data.repository.CodeResult
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

data class CodeState(
    /** False once the server said the code view is not offered here (switch off, or not the creator): the card is not drawn. */
    val visible: Boolean = true,
    val open: Boolean = false,
    val loading: Boolean = false,
    val listing: CodeListing? = null,
    val selected: String? = null,
    val error: CodeFailure? = null,
    val downloading: Boolean = false,
    /** Result of the last download: true = saved, false = failed (see [downloadError]). */
    val downloaded: Boolean? = null,
    val downloadError: CodeFailure? = null
)

/** State of the "Code" card; plain class so it can be unit-tested without Android. */
class CodeController(private val api: CodeApi, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(CodeState())
    val state: StateFlow<CodeState> = _state
    private var projectId: String? = null

    fun bind(id: String) { if (projectId != id) { projectId = id; _state.value = CodeState() } }

    fun openViewer() {
        _state.update { it.copy(open = true) }
        if (_state.value.listing == null && !_state.value.loading) load()
    }

    fun closeViewer() = _state.update { it.copy(open = false) }

    fun select(path: String) = _state.update { it.copy(selected = path) }

    fun load() {
        val id = projectId ?: return
        _state.update { it.copy(loading = true, error = null) }
        scope.launch {
            when (val r = api.list(id)) {
                is CodeResult.Ok -> _state.update { s ->
                    s.copy(loading = false, listing = r.value, selected = s.selected ?: r.value.files.firstOrNull { it.content != null }?.path)
                }
                is CodeResult.Failed -> _state.update {
                    if (r.failure == CodeFailure.HIDDEN) it.copy(loading = false, visible = false, open = false)
                    else it.copy(loading = false, error = r.failure)
                }
            }
        }
    }

    /**
     * [open] gives a stream for the file the person picked; the controller writes the ZIP of [id] into it. The project is named here
     * rather than taken from [bind]: when Android closed the app behind the file picker, the answer arrives before the screen binds.
     */
    fun download(id: String, open: suspend () -> java.io.OutputStream?) {
        bind(id)
        _state.update { it.copy(downloading = true, downloaded = null, downloadError = null) }
        scope.launch {
            val out = runCatching { open() }.getOrNull()
            val r = if (out == null) CodeResult.Failed(CodeFailure.OTHER) else out.use { api.download(id, it) }
            _state.update {
                when (r) {
                    is CodeResult.Ok -> it.copy(downloading = false, downloaded = true)
                    is CodeResult.Failed -> it.copy(downloading = false, downloaded = false, downloadError = r.failure,
                        visible = it.visible && r.failure != CodeFailure.HIDDEN)
                }
            }
        }
    }
}

@HiltViewModel
class CodeViewModel @Inject constructor(repo: CodeRepository) : ViewModel() {
    val controller = CodeController(repo, viewModelScope)

    fun saveTo(projectId: String, resolver: ContentResolver, uri: Uri) =
        controller.download(projectId) { withContext(Dispatchers.IO) { resolver.openOutputStream(uri, "w") } }
}
