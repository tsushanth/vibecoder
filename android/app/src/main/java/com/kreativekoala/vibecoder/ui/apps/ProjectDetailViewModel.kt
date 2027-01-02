package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.local.SentChange
import com.kreativekoala.vibecoder.data.local.UnsentTweak
import com.kreativekoala.vibecoder.data.repository.ChangeNews
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.util.appString
import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.AppVersion
import com.kreativekoala.vibecoder.data.model.AppVisits
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.lifecycle.Moment
import com.kreativekoala.vibecoder.lifecycle.RiskPrompts
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.util.ApkExport
import com.kreativekoala.vibecoder.util.Monetization
import com.kreativekoala.vibecoder.util.ZipExtractor
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import com.kreativekoala.vibecoder.ui.nextstep.NextStep
import com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents
import com.kreativekoala.vibecoder.ui.nextstep.NextStepPrefs
import com.kreativekoala.vibecoder.ui.nextstep.NextStepSubdomain
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import javax.inject.Inject
import okhttp3.ResponseBody.Companion.toResponseBody

data class ProjectDetailUiState(
    val project: Project? = null,
    /** The server no longer has this app (a change answered 404): the screen closes; the app is already off the Apps list. */
    val projectGone: Boolean = false,
    val isLoading: Boolean = false,
    val isLoadingPreview: Boolean = false,
    val showPreview: Boolean = false,
    val bundleDir: File? = null,
    val errorMessage: String? = null,
    val isDeploying: Boolean = false,
    val deployedUrl: String? = null,
    val showDeployDialog: Boolean = false,
    val isTweaking: Boolean = false,
    val tweakPhase: String = "",
    val feedbackSent: String? = null,
    val versionNumber: Int = 0,
    val showVersionHistory: Boolean = false,
    val versions: List<AppVersion> = emptyList(),
    val isLoadingVersions: Boolean = false,
    val isReverting: Boolean = false,
    val isExportingApk: Boolean = false,
    val apkExportProgress: String = "",
    val adsEnabled: Boolean = false,
    val deploymentId: String? = null,
    val previewUrl: String? = null,
    val visits: AppVisits? = null,
    val countingSince: String? = null,
    /** A suggested tweak to open the preview with (the next-step ideas); cleared when the preview closes. */
    val pendingTweak: String? = null,
    /** The words of a change that did not go through, to put back in the change box. */
    val tweakDraft: String? = null,
    /** What the last change came back with: an answer in words, or the builder's notes. */
    val tweakOutcome: TweakOutcome? = null,
    /** A finished change, publish or APK export waiting to be shown on this screen once it is in front and calm (see EnjoyMoment). */
    val pendingEnjoy: com.kreativekoala.vibecoder.util.EnjoyMoment.Pending? = null,
    /** The server offers quick edit (GET api/projects/modes); off = visual edit as before. */
    val quickEdit: Boolean = false,
    /** Why the screen has no app to show after a load: the screen says so with a way out instead of staying blank. */
    val loadProblem: ProjectLoadProblem? = null,
    /** Preview or publish was tapped while the app is still being built: a calm "still building" note, not an error (see [StillBuilding]). */
    val stillBuilding: Boolean = false
)

/** A load that left the screen with no app: [FAILED] (network, server) can be retried; [MISSING] is gone for good. */
/** FAILED: offline or a server error (Retry). MISSING: deleted (Back). SIGN_IN: the server refused the session (401), Retry cannot fix it. */
enum class ProjectLoadProblem { FAILED, MISSING, SIGN_IN }

@HiltViewModel
class ProjectDetailViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val projectRepository: ProjectRepository,
    private val authRepository: AuthRepository,
    private val deployRepository: DeployRepository,
    private val suggestions: com.kreativekoala.vibecoder.data.repository.SuggestionRepository,
    private val buildModes: com.kreativekoala.vibecoder.data.repository.BuildModes
) : ViewModel() {

    private val _uiState = MutableStateFlow(ProjectDetailUiState())
    val uiState: StateFlow<ProjectDetailUiState> = _uiState.asStateFlow()

    private var followJob: Job? = null

    fun loadProject(projectId: String) {
        viewModelScope.launch { _uiState.update { it.copy(quickEdit = buildModes.refresh().quickEdit) } }
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, loadProblem = null) }

            try {
                val project = projectRepository.getProject(projectId)
                Log.d("ProjectDetail", "Loaded project: ${project?.title}, bundle present: ${project?.bundle != null}, bundle length: ${project?.bundle?.length ?: 0}")
                // A change sent earlier whose end was never seen (the app was closed): ask about it instead of offering the words again.
                val interrupted = project?.let { p -> UnsentTweak.inFlight(appContext, p.id) }
                // no app in the answer: the screen says it is gone instead of showing nothing under the title bar
                _uiState.update { it.copy(project = project, isLoading = false, loadProblem = if (project == null) ProjectLoadProblem.MISSING else null, tweakDraft = if (interrupted != null) null else project?.let { p -> UnsentTweak.of(appContext, p.id) }) }
                if (project != null && interrupted != null && !_uiState.value.isTweaking) followInterrupted(project.id, interrupted)

                // Check deploy status now that project is loaded
                if (project != null) {
                    try {
                        val status = deployRepository.getDeployStatus(project.id)
                        if (status.deployed && status.url != null) {
                            _uiState.update { it.copy(deployedUrl = status.url, adsEnabled = status.adsEnabled, deploymentId = status.deploymentId) }
                        }
                    } catch (e: Exception) {
                        Log.d("ProjectDetail", "Deploy status check failed: ${e.message}")
                    }
                }

                if (project != null) loadVisits(project.id)

                // Load version count after project is available
                if (project != null) loadVersionNumber()
            } catch (e: kotlinx.coroutines.CancellationException) {
                _uiState.update { it.copy(isLoading = false) } // the screen went away: not a failure
                throw e
            } catch (e: Exception) {
                Log.e("ProjectDetail", "Failed to load project: ${e.message}", e)
                // With no app on screen the failure is shown in place, with Retry (the old dialog left a blank page behind it).
                _uiState.update {
                    if (it.project == null) it.copy(isLoading = false, loadProblem = when ((e as? retrofit2.HttpException)?.code()) {
                        404 -> ProjectLoadProblem.MISSING
                        401 -> ProjectLoadProblem.SIGN_IN
                        else -> ProjectLoadProblem.FAILED
                    })
                    else it.copy(isLoading = false, errorMessage = appContext.appString(R.string.tap_project_load_failed))
                }
            }
        }
    }

    /**
     * The person tapped an idea notice for this app: ask the server for the ideas it carried (this also records the tap) and show them as
     * chips, like the ones after a change. No ideas (a switch was turned off since, a bad or old token, offline): the screen is as before.
     */
    fun showLinkedIdeas(projectId: String) {
        val tap = com.kreativekoala.vibecoder.ui.nextstep.NextStepLink.take(projectId) ?: return
        viewModelScope.launch {
            val items = suggestions.opened(tap.token).map { id ->
                val words = id.replace('_', ' ').replaceFirstChar { it.uppercase() }
                com.kreativekoala.vibecoder.data.model.NextStepItem(id, words, words) // the app's own text for the id is used when shown
            }
            if (items.isNotEmpty() && !_uiState.value.isTweaking) _uiState.update { it.copy(tweakOutcome = TweakOutcome(nextSteps = items)) }
        }
    }

    /** Visit counts are extra: without them the screen is as before. */
    private suspend fun loadVisits(projectId: String) {
        runCatching { projectRepository.getVisits() }.onSuccess { response ->
            _uiState.update { it.copy(visits = response.byProject()[projectId], countingSince = response.countingSince) }
        }
    }

    fun loadPreview() {
        val project = _uiState.value.project ?: return

        // Prefer URL-based preview (deployed or temp preview)
        val url = project.publishedUrl ?: project.previewUrl
        // the preview's chip reads the history again each time the preview opens (see loadVersionNumber)
        if (!_uiState.value.isTweaking) loadVersionNumber()
        if (url != null) {
            _uiState.update { it.copy(previewUrl = url, showPreview = true) }
            return
        }

        // No URL — auto-deploy a temp preview
        val userId = authRepository.currentUser?.uid ?: run { signedOut(); return }
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingPreview = true) }

            // Opened while it was building: ask again first (it may have finished since the list was read); still building = say so.
            if (StillBuilding.of(project)) {
                val fresh = try { projectRepository.getProject(project.id) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
                val url = fresh?.let { it.publishedUrl ?: it.previewUrl }
                when {
                    fresh != null && url != null -> { _uiState.update { it.copy(project = fresh, isLoadingPreview = false, previewUrl = url, showPreview = true) }; return@launch }
                    fresh != null && StillBuilding.of(fresh) -> { _uiState.update { it.copy(isLoadingPreview = false, stillBuilding = true) }; return@launch }
                    fresh != null -> _uiState.update { it.copy(project = fresh) }
                    // not reachable: the deploy below asks the server, which answers 409 not_ready if it is still building
                }
            }

            try {
                // Deploy to a temp preview subdomain
                val previewSubdomain = "preview-${project.id.take(12)}"
                val response = deployChecked { deployRepository.deploy(project.id, userId, previewSubdomain) }
                if (response.success && response.url != null) {
                    // a preview is not a publish: the published address is left alone
                    _uiState.update {
                        it.copy(
                            isLoadingPreview = false,
                            previewUrl = response.url,
                            showPreview = true
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(isLoadingPreview = false, errorMessage = appContext.appString(R.string.err_preview_create))
                    }
                    RiskPrompts.onMoment(appContext, Moment.PREVIEW_FAILED)
                }
            } catch (e: StillBuildingException) {
                _uiState.update { it.copy(isLoadingPreview = false, stillBuilding = true) }
            } catch (e: Exception) {
                Log.e("ProjectDetail", "Auto-deploy preview failed: ${e.message}", e)
                _uiState.update {
                    it.copy(isLoadingPreview = false, errorMessage = appContext.appString(R.string.err_preview_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e)))
                }
                RiskPrompts.onMoment(appContext, Moment.PREVIEW_FAILED)
            }
        }
    }

    /**
     * Quick edit from the preview's panel. A saved edit's bundle replaces the stored one and an open local preview's files, the same
     * way a finished change does; the preview then reloads. Not a change: no version bump, nothing counted.
     */
    suspend fun quickEdit(body: com.kreativekoala.vibecoder.data.model.QuickEditRequest): com.kreativekoala.vibecoder.ui.preview.QuickEditResult {
        val projectId = _uiState.value.project?.id ?: return com.kreativekoala.vibecoder.ui.preview.QuickEditResult.Failed(null)
        val r = projectRepository.quickEdit(projectId, body)
        if (r is com.kreativekoala.vibecoder.ui.preview.QuickEditResult.Saved && r.bundle != null) {
            val dir = if (_uiState.value.bundleDir == null) null else try {
                withContext(Dispatchers.IO) { ZipExtractor.extractBundle(r.bundle, appContext.cacheDir) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            _uiState.update { it.copy(project = it.project?.copy(bundle = r.bundle), bundleDir = dir ?: it.bundleDir) }
        }
        return r
    }

    fun hidePreview() {
        _uiState.update { it.copy(showPreview = false, pendingTweak = null) }
    }

    /**
     * A finished change, publish or APK export is a success moment (owner rules 2026-12-23 and 2026-12-29: "Enjoying?" after any
     * finished action, while the person is looking at the result). It is remembered here and the screen runs it once this screen
     * (or its preview) is in front and calm (EnjoyMoment.ready). [awaitingReturn]: the success handed the person to another app
     * (the export's download and install flow), so it also waits until they come back. A later success replaces one not yet shown.
     */
    private fun noteSuccess(placement: String, awaitingReturn: Boolean = false) {
        _uiState.update { it.copy(pendingEnjoy = com.kreativekoala.vibecoder.util.EnjoyMoment.Pending(placement, awaitingReturn)) }
    }

    /** The screen came back to the front (ON_RESUME). */
    fun onScreenResumed() {
        _uiState.update { it.copy(pendingEnjoy = com.kreativekoala.vibecoder.util.EnjoyMoment.onResumed(it.pendingEnjoy)) }
    }

    /** The screen ran the success path for [ProjectDetailUiState.pendingEnjoy]. */
    fun enjoyMomentHandled() {
        _uiState.update { it.copy(pendingEnjoy = null) }
    }

    /** A tapped tweak idea: open the preview with the idea in the change box (nothing is sent until the person sends it). */
    fun openPreviewWithTweak(text: String) {
        _uiState.update { it.copy(pendingTweak = text) }
        loadPreview()
    }

    /** "Fix it" on the publish card: the server's fixed change request runs as a change, shown in the preview like any change. */
    fun fixSecurity(words: String) {
        tweakProject(words, via = com.kreativekoala.vibecoder.ui.publish.PublishSafety.VIA_SECURITY_FIX)
        loadPreview()
    }

    /** [autoNameFrom] set means the name was chosen for the person: if it is taken (HTTP 409) another is tried, up to three more times. */
    private suspend fun deployWithRetry(projectId: String, userId: String, subdomain: String, via: String?, autoNameFrom: String?): com.kreativekoala.vibecoder.data.model.DeployResponse {
        var name = subdomain
        var attempts = 0
        while (true) {
            try {
                return deployChecked { deployRepository.deploy(projectId, userId, name, via) }
            } catch (e: retrofit2.HttpException) {
                if (autoNameFrom != null && e.code() == 409 && ++attempts <= 3) name = NextStepSubdomain.candidate(autoNameFrom) else throw e
            }
        }
    }

    /** One tap: a name made from the app's own words plus a short random tail (a taken name is retried), then the normal deploy. */
    fun deployOneTap(subdomain: String? = null) {
        val project = _uiState.value.project ?: return
        if (_uiState.value.isDeploying) return
        deployProject(subdomain ?: NextStepSubdomain.candidate("${project.title} ${project.initialPrompt.orEmpty()}"), via = NextStep.VIA_NEXT_STEP, autoNameFrom = project.title)
    }

    fun showDeployDialog() {
        _uiState.update { it.copy(showDeployDialog = true) }
    }

    fun dismissDeployDialog() {
        _uiState.update { it.copy(showDeployDialog = false) }
    }

    /** A deploy call; a 409 `not_ready` (the app is still being built) becomes [StillBuildingException], any other error is rethrown as it was. */
    private suspend fun <T> deployChecked(call: suspend () -> T): T = try {
        call()
    } catch (e: retrofit2.HttpException) {
        if (e.code() != 409) throw e
        val body = try { e.response()?.errorBody()?.string() } catch (_: Exception) { null }
        if (StillBuilding.isNotReady(e.code(), body)) throw StillBuildingException()
        throw retrofit2.HttpException(retrofit2.Response.error<Any>(409, (body ?: "").toResponseBody(null)))
    }

    fun dismissStillBuilding() {
        _uiState.update { it.copy(stillBuilding = false) }
    }

    fun deployProject(subdomain: String, via: String? = NextStep.VIA_MANUAL, autoNameFrom: String? = null) {
        val project = _uiState.value.project ?: return
        val userId = authRepository.currentUser?.uid ?: run { signedOut(); return }
        if (StillBuilding.of(project)) { _uiState.update { it.copy(showDeployDialog = false, stillBuilding = true) }; return }

        val publishStartedAt = System.currentTimeMillis()
        viewModelScope.launch {
            _uiState.update { it.copy(isDeploying = true, showDeployDialog = false) }

            try {
                val response = deployWithRetry(project.id, userId, subdomain.trim().lowercase(), via, autoNameFrom)

                if (response.success && response.url != null) {
                    _uiState.update {
                        it.copy(
                            isDeploying = false,
                            deployedUrl = response.url
                        )
                    }
                    com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.PUBLISH, publishStartedAt)
                    if (response.url != null) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_PUBLISH)
                    // Reload project to get updated publishedUrl
                    loadProject(project.id)
                } else {
                    _uiState.update {
                        it.copy(
                            isDeploying = false,
                            errorMessage = appContext.appString(R.string.err_deploy_retry)
                        )
                    }
                    com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.PUBLISH, publishStartedAt, "not_published")
                    RiskPrompts.onMoment(appContext, Moment.PUBLISH_FAILED)
                }
            } catch (e: StillBuildingException) {
                _uiState.update { it.copy(isDeploying = false, stillBuilding = true) }
            } catch (e: Exception) {
                Log.e("ProjectDetail", appContext.appString(R.string.err_deploy_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e)), e)
                _uiState.update {
                    it.copy(
                        isDeploying = false,
                        errorMessage = appContext.appString(R.string.err_deploy_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))
                    )
                }
                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.PUBLISH, publishStartedAt, com.kreativekoala.vibecoder.util.Trail.code(e))
                RiskPrompts.onMoment(appContext, Moment.PUBLISH_FAILED)
            }
        }
    }

    fun checkDeployStatus() {
        val project = _uiState.value.project ?: return

        viewModelScope.launch {
            try {
                val status = deployRepository.getDeployStatus(project.id)
                if (status.deployed && status.url != null) {
                    _uiState.update { it.copy(deployedUrl = status.url, deploymentId = status.deploymentId) }
                }
            } catch (e: Exception) {
                Log.d("ProjectDetail", "Deploy status check failed: ${e.message}")
            }
        }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    /** A tap that needs the account found the session gone: say so instead of doing nothing. */
    private fun signedOut() {
        _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_changes), showDeployDialog = false) }
    }

    // MARK: - Tweak

    /** Shows a change that was sent before the app was closed: still applying, applied (with its notes), or not gone through. */
    private fun followInterrupted(projectId: String, change: SentChange) {
        val userId = authRepository.currentUser?.uid ?: return
        _uiState.update { it.copy(isTweaking = true, tweakPhase = appContext.appString(R.string.progress_applying_changes), tweakDraft = null) }
        followJob?.cancel()
        followJob = viewModelScope.launch {
            try {
                projectRepository.followChange(projectId, userId, change).collect { news ->
                    when (news) {
                        is ChangeNews.StillRunning -> Unit
                        is ChangeNews.Applied -> showApplied(projectId, news)
                        is ChangeNews.Answered -> {
                            UnsentTweak.forget(appContext, projectId)
                            _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakOutcome = TweakOutcome(reply = news.reply)) }
                        }
                        is ChangeNews.Failed -> {
                            UnsentTweak.settled(appContext, projectId)
                            _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakDraft = change.words, errorMessage = appContext.appString(R.string.build_chat_tweak_failed)) }
                        }
                        is ChangeNews.Unconfirmed -> _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakDraft = change.words) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("ProjectDetail", "Could not follow the earlier change: ${e.message}")
                _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakDraft = change.words) }
            }
        }
    }

    private suspend fun showApplied(projectId: String, news: ChangeNews.Applied) {
        UnsentTweak.forget(appContext, projectId)
        val fresh = try { projectRepository.getProject(projectId) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        // an open preview of local files is given the new ones
        val dir = fresh?.bundle?.takeIf { it.isNotBlank() && _uiState.value.bundleDir != null }?.let { b ->
            try { withContext(Dispatchers.IO) { ZipExtractor.extractBundle(b, appContext.cacheDir) } } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        }
        val count = try { projectRepository.getVersions(projectId).size } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        _uiState.update {
            it.copy(
                isTweaking = false, tweakPhase = "", tweakDraft = null,
                project = fresh ?: it.project,
                bundleDir = dir ?: it.bundleDir,
                versionNumber = count ?: it.versionNumber,
                tweakOutcome = TweakOutcome(notes = news.notes) // without notes the card says the preview was updated
            )
        }
        com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.CHANGE, 0L) // a change that finished while away: its start time is not known here
        if (news.notes?.unchanged != true) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_CHANGE)
    }

    /**
     * The app changed without this screen making the change (an Autopilot change landed or was undone): reload the project, an open
     * local preview and the version count quietly, as after a normal change, without the loading screen.
     */
    fun reloadAfterOutsideChange(projectId: String) {
        viewModelScope.launch {
            val fresh = try { projectRepository.getProject(projectId) } catch (e: CancellationException) { throw e } catch (e: Exception) { null } ?: return@launch
            val dir = fresh.bundle?.takeIf { it.isNotBlank() && _uiState.value.bundleDir != null }?.let { b ->
                try { withContext(Dispatchers.IO) { ZipExtractor.extractBundle(b, appContext.cacheDir) } } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            }
            val count = try { projectRepository.getVersions(projectId).size } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            _uiState.update { it.copy(project = fresh, bundleDir = dir ?: it.bundleDir, versionNumber = count ?: it.versionNumber) }
        }
    }

    /** [runtimeErrors]: what the app threw in the preview, when the change is a "Fix this". */
    fun tweakProject(tweakDescription: String, via: String? = null, runtimeErrors: List<String> = emptyList()) {
        val desc = tweakDescription.trim()
        if (desc.isEmpty()) return

        val projectId = _uiState.value.project?.id ?: return
        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_changes), tweakDraft = desc) }
            return
        }

        NextStepPrefs.markTweaked(appContext) // the next-day reminder is only for people who have not changed their first app
        followJob?.cancel()
        if (runtimeErrors.isNotEmpty()) com.kreativekoala.vibecoder.util.RatingQuiet.error("runtime_errors") // a broken app: no rating prompt now
        val changeStartedAt = System.currentTimeMillis()
        viewModelScope.launch {
            _uiState.update { it.copy(isTweaking = true, tweakPhase = appContext.appString(R.string.progress_applying_changes), tweakDraft = null, tweakOutcome = null) }
            UnsentTweak.keep(appContext, projectId, desc)

            try {
                projectRepository.tweak(
                    projectId = projectId,
                    userId = userId,
                    tweakDescription = desc,
                    via = via,
                    runtimeErrors = runtimeErrors
                ).collect { event ->
                    when (event) {
                        is SseEvent.Queued -> { /* not used for tweaks */ }
                        is SseEvent.Status -> {
                            _uiState.update {
                                it.copy(tweakPhase = com.kreativekoala.vibecoder.util.ServerProgressText.lineOrLocalized(appContext, event.phase, event.detail.ifEmpty { event.message }, event.stageText, tweak = true))
                            }
                        }
                        is SseEvent.Result -> {
                            val bundleDir = withContext(Dispatchers.IO) {
                                ZipExtractor.extractBundle(event.bundle, appContext.cacheDir)
                            }
                            UnsentTweak.forget(appContext, projectId)
                            val notes = event.notes?.takeIf { it.hasContent }
                            val nextSteps = com.kreativekoala.vibecoder.data.model.NextStepsParser.parse(event.nextSteps)
                            _uiState.update {
                                it.copy(
                                    isTweaking = false,
                                    tweakPhase = "",
                                    tweakOutcome = if (notes != null || nextSteps.isNotEmpty()) TweakOutcome(notes = notes, nextSteps = nextSteps) else null,
                                    bundleDir = bundleDir,
                                    versionNumber = if (notes?.unchanged == true || it.versionNumber == 0) it.versionNumber else it.versionNumber + 1
                                )
                            }
                            com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.CHANGE, changeStartedAt)
                            if (notes?.unchanged != true) loadVersionNumber(atLeast = _uiState.value.versionNumber)
                            if (notes?.unchanged != true) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_CHANGE)
                        }
                        is SseEvent.Reply -> {
                            // A question about the app: answered in words, nothing changed.
                            UnsentTweak.forget(appContext, projectId)
                            com.kreativekoala.vibecoder.util.Trail.outcome(com.kreativekoala.vibecoder.util.Trail.CHANGE, com.kreativekoala.vibecoder.util.Trail.REPLY, changeStartedAt)
                            _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakOutcome = TweakOutcome(reply = event.reply)) }
                        }
                        is SseEvent.Error -> {
                            if (event.projectGone) {
                                // The app was deleted elsewhere: not a failed change. Off the Apps list, and this screen closes.
                                UnsentTweak.forget(appContext, projectId)
                                com.kreativekoala.vibecoder.data.local.GoneProjects.markDeletedDuringChange(projectId) // "This app was deleted, so the change wasn't made."
                                _uiState.update { it.copy(isTweaking = false, tweakPhase = "", projectGone = true) }
                                return@collect
                            }
                            // a dropped connection may be a change still building: leave it to be asked about on return
                            if (!event.connectionLost) UnsentTweak.settled(appContext, projectId)
                            com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.CHANGE, changeStartedAt, when { event.systemBusy -> "system_busy"; event.connectionLost -> "connection_lost"; else -> "change_error" })
                            val busy = if (Monetization.ALL_FREE) R.string.create_busy_body_free else R.string.create_busy_body_pro
                            val message = if (event.systemBusy) appContext.appString(busy) else if (event.httpStatus == 401) appContext.appString(R.string.err_sign_in_tweak) else if (event.rawHttp) appContext.appString(R.string.change_failed_unchanged) else event.error
                            _uiState.update {
                                it.copy(isTweaking = false, tweakPhase = "", errorMessage = message, tweakDraft = desc)
                            }
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e // the screen is closing: the change is still to be asked about
            } catch (e: Exception) {
                UnsentTweak.settled(appContext, projectId)
                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.CHANGE, changeStartedAt, com.kreativekoala.vibecoder.util.Trail.code(e))
                _uiState.update {
                    it.copy(isTweaking = false, tweakPhase = "", errorMessage = appContext.appString(R.string.err_failed_reason, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e)), tweakDraft = desc)
                }
            }
        }
    }

    fun dismissTweakOutcome() {
        _uiState.update { it.copy(tweakOutcome = null) }
    }

    /** The person emptied the change box: the words that did not go through are no longer wanted. */
    /** A change whose plan was cancelled: its words go back in the box, unsent. */
    fun restoreTweakDraft(words: String) {
        _uiState.update { it.copy(tweakDraft = words) }
    }

    fun dropTweakDraft() {
        _uiState.value.project?.id?.let { UnsentTweak.forget(appContext, it) }
        _uiState.update { it.copy(tweakDraft = null) }
    }

    // MARK: - Feedback

    fun sendFeedback(rating: String) {
        val projectId = _uiState.value.project?.id ?: return
        val userId = authRepository.currentUser?.uid ?: return

        _uiState.update { it.copy(feedbackSent = rating) }

        viewModelScope.launch {
            try {
                projectRepository.sendFeedback(projectId, userId, rating)
            } catch (e: Exception) {
                Log.e("ProjectDetail", "Feedback failed: ${e.message}")
            }
        }
    }

    // MARK: - Version History

    private var versionCountJob: kotlinx.coroutines.Job? = null

    /**
     * The chip counts the versions in the history list. [atLeast]: just after a change the new version may not be listed yet. While the
     * chip shows no version (an app opened right after its first build: the code repo is made a moment later), an empty history is
     * asked again a few times.
     */
    fun loadVersionNumber(atLeast: Int = 0) {
        val projectId = _uiState.value.project?.id ?: return
        val retries = if (_uiState.value.versionNumber == 0) com.kreativekoala.vibecoder.ui.preview.VERSION_COUNT_RETRY_DELAYS_MS else emptyList()
        versionCountJob?.cancel()
        versionCountJob = viewModelScope.launch {
            try {
                val n = com.kreativekoala.vibecoder.ui.preview.readVersionCount(retries) {
                    if (_uiState.value.project?.id != projectId) throw kotlinx.coroutines.CancellationException("left the project")
                    projectRepository.getVersions(projectId).size
                }
                if (n > 0 && _uiState.value.project?.id == projectId) _uiState.update { it.copy(versionNumber = maxOf(n, atLeast)) }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.d("ProjectDetail", "Could not load version count: ${e.message}")
            }
        }
    }

    fun showVersionHistory() {
        // no app: nothing to list (the sheet would otherwise spin forever)
        val projectId = _uiState.value.project?.id ?: return
        _uiState.update { it.copy(showVersionHistory = true, isLoadingVersions = true) }

        viewModelScope.launch {
            try {
                val versions = projectRepository.getVersions(projectId)
                // the chip says how many versions this list holds
                _uiState.update {
                    it.copy(versions = versions, isLoadingVersions = false, versionNumber = if (versions.isEmpty()) it.versionNumber else versions.size)
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoadingVersions = false,
                        errorMessage = appContext.appString(R.string.err_versions_load)
                    )
                }
            }
        }
    }

    fun dismissVersionHistory() {
        _uiState.update { it.copy(showVersionHistory = false) }
    }

    fun revertToVersion(sha: String) {
        val projectId = _uiState.value.project?.id ?: return
        val userId = authRepository.currentUser?.uid ?: run { signedOut(); return }

        viewModelScope.launch {
            _uiState.update { it.copy(isReverting = true) }

            try {
                val response = projectRepository.revertToVersion(projectId, sha, userId)
                if (response.success && response.bundle != null) {
                    val bundleDir = withContext(Dispatchers.IO) {
                        ZipExtractor.extractBundle(response.bundle, appContext.cacheDir)
                    }
                    // Reload versions to get correct count
                    val versions = projectRepository.getVersions(projectId)
                    _uiState.update {
                        it.copy(
                            isReverting = false,
                            showVersionHistory = false,
                            bundleDir = bundleDir,
                            versionNumber = versions.size,
                            versions = versions
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(isReverting = false, errorMessage = appContext.appString(R.string.err_version_restore))
                    }
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(isReverting = false, errorMessage = appContext.appString(R.string.err_restore_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e)))
                }
            }
        }
    }

    // MARK: - Ads Toggle

    fun toggleAds(enabled: Boolean) {
        val project = _uiState.value.project ?: return
        val userId = authRepository.currentUser?.uid ?: return

        viewModelScope.launch {
            try {
                val response = deployRepository.toggleAds(project.id, userId, enabled)
                _uiState.update { it.copy(adsEnabled = response.adsEnabled) }
            } catch (e: Exception) {
                Log.e("ProjectDetail", "Toggle ads failed: ${e.message}")
                _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_ads_update, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))) }
            }
        }
    }

    // MARK: - Export APK

    fun exportApk() {
        val project = _uiState.value.project ?: return
        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_export)) }
            return
        }

        val exportStartedAt = System.currentTimeMillis()
        viewModelScope.launch {
            _uiState.update { it.copy(isExportingApk = true, apkExportProgress = appContext.appString(R.string.progress_building_android)) }

            try {
                // The server builds from the stored project and answers with a short-lived download link. The app does not write the
                // file or call the installer itself: the browser's download and install flow does that, so the app needs no
                // install permission.
                val response = projectRepository.exportApk(project.id, userId)
                val link = ApkExport.downloadLink(response)
                if (link == null) {
                    _uiState.update {
                        it.copy(
                            isExportingApk = false,
                            apkExportProgress = "",
                            errorMessage = response.error?.let { e -> appContext.appString(R.string.err_export_failed, e) }
                                ?: appContext.appString(R.string.err_export_failed, "")
                        )
                    }
                    com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.EXPORT, exportStartedAt, "no_link")
                    return@launch
                }
                _uiState.update { it.copy(isExportingApk = false, apkExportProgress = "", errorMessage = null) }
                com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.EXPORT, exportStartedAt)
                // The export is done once the browser has the link; the moment waits until the person is back on this screen.
                if (openInBrowser(link)) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_EXPORT, awaitingReturn = true)
            } catch (e: Exception) {
                Log.e("ProjectDetail", "APK export failed: ${e.message}", e)
                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.EXPORT, exportStartedAt, com.kreativekoala.vibecoder.util.Trail.code(e))
                _uiState.update {
                    it.copy(
                        isExportingApk = false,
                        apkExportProgress = "",
                        errorMessage = appContext.appString(R.string.err_export_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))
                    )
                }
            }
        }
    }

    private fun openInBrowser(url: String): Boolean {
        return try {
            appContext.startActivity(ApkExport.viewIntent(url))
            NextStepEvents.exportOpened()
            true
        } catch (e: Exception) {
            Log.e("ProjectDetail", "Opening the export link failed: ${e.message}", e)
            // no browser on the phone (or the system refused): say so, never the exception's text
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.tap_no_browser)) }
            false
        }
    }
}
