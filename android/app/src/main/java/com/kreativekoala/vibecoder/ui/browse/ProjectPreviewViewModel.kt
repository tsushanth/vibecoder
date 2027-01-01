package com.kreativekoala.vibecoder.ui.browse

import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.util.appString
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.remote.SseHttpErrors
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.util.ZipExtractor
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import java.io.File
import javax.inject.Inject

data class ProjectPreviewUiState(
    val project: Project? = null,
    val isLoading: Boolean = false,
    val bundleDir: File? = null,
    val showPreview: Boolean = false,
    val isForkingProject: Boolean = false,
    val forkedProjectId: String? = null,
    val canRemix: Boolean = false, // false for your own app: the server refuses to fork it
    val errorMessage: String? = null,
    /** A load has finished: with no app and no error the screen says the app is not available instead of staying blank. */
    val loadFinished: Boolean = false
)

@HiltViewModel
class ProjectPreviewViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val projectRepository: ProjectRepository,
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(ProjectPreviewUiState())
    val uiState: StateFlow<ProjectPreviewUiState> = _uiState.asStateFlow()

    fun loadProject(projectId: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true) }

            try {
                val project = projectRepository.getProject(projectId)
                val canRemix = project != null && project.creatorId != authRepository.currentUser?.uid
                _uiState.update { it.copy(project = project, isLoading = false, canRemix = canRemix, loadFinished = true) }

                // Auto-extract bundle for preview
                if (project?.bundle != null) {
                    val bundleDir = withContext(Dispatchers.IO) {
                        ZipExtractor.extractBundle(project.bundle, appContext.cacheDir)
                    }
                    _uiState.update { it.copy(bundleDir = bundleDir, showPreview = true) }
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(isLoading = false, errorMessage = appContext.appString(R.string.tap_project_load_failed), loadFinished = true)
                }
            }
        }
    }

    fun forkProject() {
        if (!_uiState.value.canRemix) return
        val project = _uiState.value.project ?: return
        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_changes)) }
            return
        }
        val userName = authRepository.currentUser?.displayName

        viewModelScope.launch {
            _uiState.update { it.copy(isForkingProject = true, errorMessage = null) }

            try {
                val forkedId = projectRepository.forkProject(
                    projectId = project.id,
                    userId = userId,
                    userName = userName,
                    newTitle = "${project.title} (Fork)"
                )
                _uiState.update {
                    it.copy(
                        isForkingProject = false,
                        forkedProjectId = forkedId
                    )
                }
            } catch (e: Exception) {
                // Prefer the server's own sentence over "HTTP 400".
                val serverSays = (e as? HttpException)?.response()?.errorBody()?.string()?.let(SseHttpErrors::serverMessage)
                _uiState.update {
                    it.copy(
                        isForkingProject = false,
                        errorMessage = appContext.appString(R.string.err_fork_failed, serverSays ?: com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))
                    )
                }
            }
        }
    }
}
