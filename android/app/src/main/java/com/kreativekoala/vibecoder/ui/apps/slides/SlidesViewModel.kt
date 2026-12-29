package com.kreativekoala.vibecoder.ui.apps.slides

import android.content.ContentResolver
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.repository.BuildModes
import com.kreativekoala.vibecoder.data.repository.SlidesApi
import com.kreativekoala.vibecoder.data.repository.SlidesFormat
import com.kreativekoala.vibecoder.data.repository.SlidesRepository
import com.kreativekoala.vibecoder.data.repository.SlidesResult
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

data class SlidesState(
    /** Only a project the server says is a deck, while the server offers slides, shows the deck buttons. */
    val isDeck: Boolean = false,
    /** The file being saved, or null. */
    val saving: SlidesFormat? = null,
    /** How the last save ended; null = nothing to say. */
    val result: SlidesResult? = null
)

/** State of the deck buttons (Present, Download PowerPoint, Download PDF); plain class so it can be unit-tested without Android. */
class SlidesController(private val api: SlidesApi, private val scope: CoroutineScope, private val slidesOffered: suspend () -> Boolean) {
    private val _state = MutableStateFlow(SlidesState())
    val state: StateFlow<SlidesState> = _state
    private var projectId: String? = null

    /** Asks once per project whether it is a deck; nothing is asked while the server does not offer slides. */
    fun bind(id: String) {
        if (projectId == id) return
        projectId = id
        _state.value = SlidesState()
        scope.launch {
            val deck = slidesOffered() && api.isDeck(id) == true
            if (projectId == id) _state.update { it.copy(isDeck = deck) }
        }
    }

    /**
     * [open] gives a stream for the file the person picked. The project is named here rather than taken from [bind]: when Android
     * closed the app behind the file picker, the answer arrives before the screen binds.
     */
    fun download(id: String, format: SlidesFormat, open: suspend () -> java.io.OutputStream?) {
        _state.update { it.copy(saving = format, result = null) }
        scope.launch {
            val out = runCatching { open() }.getOrNull()
            val r = if (out == null) SlidesResult.FAILED else out.use { api.download(id, format, it) }
            _state.update { it.copy(saving = null, result = r) }
        }
    }
}

@HiltViewModel
class SlidesViewModel @Inject constructor(repo: SlidesRepository, modes: BuildModes) : ViewModel() {
    val controller = SlidesController(repo, viewModelScope) { modes.refresh().slides }

    fun saveTo(projectId: String, format: SlidesFormat, resolver: ContentResolver, uri: Uri) =
        controller.download(projectId, format) { withContext(Dispatchers.IO) { resolver.openOutputStream(uri, "w") } }
}
