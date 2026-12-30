package com.kreativekoala.vibecoder.ui.apps.dash

import android.content.ContentResolver
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.DataFile
import com.kreativekoala.vibecoder.data.repository.BuildModes
import com.kreativekoala.vibecoder.data.repository.DashApi
import com.kreativekoala.vibecoder.data.repository.DashReplaceResult
import com.kreativekoala.vibecoder.data.repository.DashRepository
import com.kreativekoala.vibecoder.data.repository.DashRules
import com.kreativekoala.vibecoder.ui.create.DataFileReader
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

data class DashState(
    /** Only a project the server says is a dashboard (or one this thread just built as one), while the mode is on. */
    val isDashboard: Boolean = false,
    val replacing: Boolean = false,
    /** The file name of the last data that replaced the old: "Data updated from {name}." */
    val replacedName: String? = null,
    val problem: DashRules.Problem? = null,
    /** The new bundle of the last replace, handed once to a preview already on screen. */
    val newBundle: String? = null
)

/** State of a dashboard's actions (Open dashboard, Replace data); plain class so it can be unit-tested without Android. */
class DashController(private val api: DashApi, private val scope: CoroutineScope, private val dashOffered: suspend () -> Boolean) {
    private val _state = MutableStateFlow(DashState())
    val state: StateFlow<DashState> = _state
    private var projectId: String? = null

    /** Asks once per project whether it is a dashboard; nothing is asked while the server's switch is off. [known] skips the question. */
    fun bind(id: String, known: Boolean = false) {
        if (projectId == id) return
        projectId = id
        _state.value = DashState()
        scope.launch {
            val dash = dashOffered() && (known || api.isDashboard(id) == true)
            if (projectId == id) _state.update { it.copy(isDashboard = dash) }
        }
    }

    /** A file the reader refused before anything was sent. */
    fun refused(problem: DashRules.Problem) {
        _state.update { it.copy(problem = problem, replacedName = null) }
    }

    fun replace(id: String, file: DataFile) {
        if (_state.value.replacing) return
        _state.update { it.copy(replacing = true, problem = null, replacedName = null) }
        scope.launch {
            when (val r = api.replace(id, file)) {
                is DashReplaceResult.Ok -> _state.update { it.copy(replacing = false, replacedName = file.name, newBundle = r.bundle) }
                is DashReplaceResult.Refused -> _state.update { it.copy(replacing = false, problem = r.problem) }
            }
        }
    }

    fun bundleTaken() {
        _state.update { it.copy(newBundle = null) }
    }
}

@HiltViewModel
class DashViewModel @Inject constructor(repo: DashRepository, modes: BuildModes) : ViewModel() {
    val controller = DashController(repo, viewModelScope) { modes.refresh().dataDash }

    /** A spreadsheet picked for "Replace data": read here (type, 5 MB), then sent. */
    fun replaceFrom(projectId: String, resolver: ContentResolver, uri: Uri) {
        viewModelScope.launch {
            when (val r = withContext(Dispatchers.IO) { DataFileReader.read(resolver, uri) }) {
                is DataFileReader.Read.Ok -> controller.replace(projectId, r.file)
                is DataFileReader.Read.Refused -> controller.refused(r.problem)
            }
        }
    }
}
