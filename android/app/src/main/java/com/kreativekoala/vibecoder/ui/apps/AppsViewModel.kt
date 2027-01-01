package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.util.appString
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.AppVisits
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.util.NotificationHelper
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import javax.inject.Inject

data class AppsUiState(
    val projects: List<Project> = emptyList(),
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val errorMessage: String? = null,
    val visits: Map<String, AppVisits> = emptyMap()
)

@HiltViewModel
class AppsViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val projectRepository: ProjectRepository,
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(AppsUiState())
    val uiState: StateFlow<AppsUiState> = _uiState.asStateFlow()

    /** Apps whose delete is in flight: kept off the list even if a refresh that started before the delete still returns them. */
    private val deleting = mutableSetOf<String>()

    init {
        loadProjects()
        // An app found deleted elsewhere (a change answered 404) leaves the list at once.
        viewModelScope.launch {
            com.kreativekoala.vibecoder.data.local.GoneProjects.ids.collect { gone ->
                if (gone.isNotEmpty()) _uiState.update { state -> state.copy(projects = state.projects.filter { it.id !in gone }) }
            }
        }
    }

    fun loadProjects() {
        val userId = authRepository.currentUser?.uid ?: return
        viewModelScope.launch { fetchProjects(userId) }
    }

    /** The error has been shown to the user. */
    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private suspend fun fetchProjects(userId: String) {
        run {
            _uiState.update { it.copy(isLoading = it.projects.isEmpty(), isRefreshing = it.projects.isNotEmpty()) }

            try {
                val projects = projectRepository.getMyProjects(userId).filter { it.id !in deleting && it.id !in com.kreativekoala.vibecoder.data.local.GoneProjects }
                Log.d("Apps", "Loaded ${projects.size} projects: ${projects.map { "${it.title.take(20)}(${it.status})" }}")

                // Notify if any previously-building project is now ready
                val previousBuildingIds = _uiState.value.projects
                    .filter { it.status == "building" }.map { it.id }.toSet()
                val newlyReady = projects.filter { it.id in previousBuildingIds && it.status == "ready" }
                if (newlyReady.isNotEmpty()) {
                    NotificationHelper.showGenerationComplete(
                        appContext,
                        title = com.kreativekoala.vibecoder.util.ReadyNotice.title(appContext),
                        body = com.kreativekoala.vibecoder.util.ReadyNotice.body(appContext, com.kreativekoala.vibecoder.util.ReadyNotice.appName(newlyReady.first().title, null)),
                        projectId = newlyReady.first().id
                    )
                }

                _uiState.update {
                    it.copy(
                        projects = projects,
                        isLoading = false,
                        isRefreshing = false,
                        errorMessage = null
                    )
                }

                // Visit counts are extra: without them the list is simply shown as before.
                if (projects.any { !it.publishedUrl.isNullOrBlank() }) {
                    runCatching { projectRepository.getVisits().byProject() }.onSuccess { visits ->
                        _uiState.update { it.copy(visits = visits) }
                    }
                }
            } catch (e: CancellationException) {
                // the screen went away mid-read: not a failure, and no "connection failed" for it
                _uiState.update { it.copy(isLoading = false, isRefreshing = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        isRefreshing = false,
                        // an expired session says sign in (Retry alone would fail the same way); anything else, the connection
                        errorMessage = appContext.appString(
                            if ((e as? retrofit2.HttpException)?.code() == 401) R.string.err_sign_in_changes else R.string.app_data_error_network
                        )
                    )
                }
            }
        }
    }

    fun retryProject(project: Project) {
        val userId = authRepository.currentUser?.uid ?: return
        viewModelScope.launch {
            // Optimistically flip card to building by updating the status in-list
            updateProjectStatus(project.id, "building")
            try {
                projectRepository.retryProject(project.id, userId)
                // Poll until the build completes (backend uses async callback mode)
                pollProjectUntilReady(project.id)
            } catch (e: Exception) {
                updateProjectStatus(project.id, "failed")
            }
        }
    }

    private fun pollProjectUntilReady(projectId: String, reloadWhenDone: Boolean = false) {
        viewModelScope.launch {
            val maxAttempts = 36 // 6 minutes at 10s intervals
            for (attempt in 1..maxAttempts) {
                kotlinx.coroutines.delay(10_000)
                try {
                    val project = projectRepository.getProject(projectId)
                    if (project != null && project.status != "building") {
                        // Update this project's status in the list
                        updateProjectStatus(projectId, project.status ?: "failed")
                        if (project.status == "ready") {
                            NotificationHelper.showGenerationComplete(
                                appContext,
                                title = com.kreativekoala.vibecoder.util.ReadyNotice.title(appContext),
                                body = com.kreativekoala.vibecoder.util.ReadyNotice.body(appContext, com.kreativekoala.vibecoder.util.ReadyNotice.appName(project.title, null)),
                                projectId = projectId
                            )
                        }
                        if (reloadWhenDone) loadProjects()
                        return@launch
                    }
                } catch (e: Exception) {
                    Log.d("Apps", "Poll attempt $attempt failed: ${e.message}")
                }
            }
            // Timed out — reload full list to get accurate state
            loadProjects()
        }
    }

    private fun updateProjectStatus(projectId: String, status: String) {
        _uiState.update { state ->
            state.copy(projects = state.projects.map { p ->
                if (p.id == projectId) Project(
                    id = p.id, title = p.title, description = p.description,
                    creatorId = p.creatorId, creatorName = p.creatorName,
                    projectType = p.projectType, isPublic = p.isPublic,
                    isFeatured = p.isFeatured, playCount = p.playCount,
                    viewCount = p.viewCount, forkCount = p.forkCount,
                    rating = p.rating, initialPrompt = p.initialPrompt,
                    githubRepo = p.githubRepo, tweakCount = p.tweakCount,
                    freeTweaksRemaining = p.freeTweaksRemaining,
                    publishedUrl = p.publishedUrl, previewUrl = p.previewUrl,
                    thumbnailUrl = p.thumbnailUrl, status = status,
                    parentProjectId = p.parentProjectId,
                    creationMethod = p.creationMethod,
                    createdAt = p.createdAt, updatedAt = p.updatedAt
                ) else p
            })
        }
    }

    /** "Tap to change it" on an automatically answered build: rebuild the same project with the option the person picked. */
    fun changeAutoChoice(projectId: String, option: Int) {
        val userId = authRepository.currentUser?.uid ?: return
        val round = _uiState.value.projects.firstOrNull { it.id == projectId }?.autoChoice?.round ?: return
        viewModelScope.launch {
            val failure = try {
                projectRepository.answer(projectId, com.kreativekoala.vibecoder.data.model.AnswerRequest(userId = userId, option = option, round = round))
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                appContext.appString(R.string.err_build_start)
            }
            if (failure != null) {
                fetchProjects(userId)
                _uiState.update { it.copy(errorMessage = failure) }
                return@launch
            }
            // The pick started a rebuild: the card drops the old notice and shows building at once (the list read right after can
            // still be the pre-pick row), then is read again when the rebuild finishes.
            _uiState.update { it.copy(projects = afterChoicePicked(it.projects, projectId)) }
            fetchProjects(userId)
            _uiState.update { it.copy(projects = afterChoicePicked(it.projects, projectId, onlyIfStillOffered = true)) }
            pollProjectUntilReady(projectId, reloadWhenDone = true)
        }
    }

    fun deleteProject(projectId: String) {
        val userId = authRepository.currentUser?.uid ?: return

        // Off the list at once (the server's delete also takes the site, domain and repo down, which can take a while), then the
        // list is read again so it shows what the server has. A failed delete brings the app back with the error.
        deleting += projectId
        _uiState.update { state -> state.copy(projects = state.projects.filter { it.id != projectId }) }
        viewModelScope.launch {
            val failure = try {
                projectRepository.deleteProject(projectId, userId)
                null
            } catch (e: CancellationException) {
                deleting -= projectId
                throw e
            } catch (e: Exception) {
                appContext.appString(R.string.err_delete_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))
            }
            deleting -= projectId
            // The reload clears errors when it works, so a failed delete is reported after it.
            fetchProjects(userId)
            if (failure != null) _uiState.update { it.copy(errorMessage = failure) }
        }
    }
}

/**
 * After a different option was picked on an auto-answered card: that app is rebuilding, so it no longer offers the change. With
 * [onlyIfStillOffered], only a row that still carries the old offer is changed (a fresh read that already moved on is kept).
 */
internal fun afterChoicePicked(projects: List<com.kreativekoala.vibecoder.data.model.Project>, projectId: String, onlyIfStillOffered: Boolean = false) =
    projects.map { p ->
        if (p.id != projectId || (onlyIfStillOffered && p.autoChoice == null)) p else p.copy(status = "building", autoChoice = null)
    }
