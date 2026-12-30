package com.kreativekoala.vibecoder.data.repository

import com.google.gson.Gson
import com.kreativekoala.vibecoder.data.local.SentChange
import com.kreativekoala.vibecoder.data.model.*
import com.kreativekoala.vibecoder.data.remote.SseStreamReader
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.util.AppLanguage
import com.kreativekoala.vibecoder.util.Constants
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class ProjectRepository @Inject constructor(
    private val api: VibeBuildApi,
    private val sseStreamReader: SseStreamReader,
    private val supabase: SupabaseClient,
    private val gson: Gson
) {

    private fun getAccessToken(): String? {
        return supabase.auth.currentAccessTokenOrNull()
    }

    suspend fun getMyProjects(userId: String): List<Project> {
        val response = api.getMyProjects(userId)
        return response.projects
    }

    /** Visit counts per published project. Throws when they could not be read. */
    suspend fun getVisits(): VisitsResponse = api.getVisits()

    suspend fun getBuildLimits(): com.kreativekoala.vibecoder.data.model.BuildLimitsResponse = api.buildLimits()

    /** Real total for the user, paging /my (max 100 per page) until exhausted. */
    suspend fun countMyProjects(userId: String): Int {
        val pageSize = 100
        var offset = 0
        var seen = 0
        while (true) {
            val page = api.getMyProjects(userId, limit = pageSize, offset = offset)
            seen += page.projects.size
            if (!page.hasMore || page.projects.isEmpty()) return maxOf(seen, page.totalCount)
            offset += page.projects.size
        }
    }

    suspend fun getProject(id: String): Project? {
        val response = api.getProject(id)
        return response.project
    }

    /** Returns null when the endpoint doesn't exist (404); throws on other failures. */
    /** Keeps the recommended answer to an open question; the list as it is now. Throws on refusal (409: already answered). */
    suspend fun keepOpenQuestion(projectId: String, userId: String, questionId: String): List<OpenQuestion> =
        OpenQuestionsParser.parse(api.keepOpenQuestion(projectId, questionId, OpenKeepRequest(userId)).questions)

    suspend fun getProgress(id: String): ProjectProgress? {
        return try {
            api.getProgress(id)
        } catch (e: retrofit2.HttpException) {
            if (e.code() == 404) null else throw e
        }
    }

    /** Sends the person's answer. Throws on refusal (409: the question is no longer open). */
    suspend fun answer(projectId: String, request: AnswerRequest) {
        api.answerQuestion(projectId, request)
    }

    /** Optional plan step. Returns null on any failure so callers skip straight to building. */
    suspend fun plan(prompt: String): BuildPlan? = (planAttempt(prompt) as? PlanAttempt.Ready)?.plan

    /** One try of the plan step; a 503 the server marks as worth one more try comes back as [PlanAttempt.RetryAfter] (see PlanRetry). */
    suspend fun planAttempt(prompt: String, outputType: String? = null): PlanAttempt {
        return try {
            val r = api.planProject(PlanRequest(prompt, outputType))
            val plan = if (r.success) r.plan?.takeIf { it.summary.isNotBlank() || !it.features.isNullOrEmpty() } else null
            if (plan != null) PlanAttempt.Ready(plan) else PlanAttempt.Failed
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: retrofit2.HttpException) {
            val body = try { e.response()?.errorBody()?.string() } catch (_: Exception) { null }
            PlanRetry.delayMs(e.code(), PlanRetry.codeOf(body), e.response()?.headers()?.get("Retry-After"))
                ?.let { PlanAttempt.RetryAfter(it) } ?: PlanAttempt.Failed
        } catch (e: Exception) {
            PlanAttempt.Failed
        }
    }

    private val _deletedIds = MutableStateFlow<Set<String>>(emptySet())
    /**
     * Apps deleted in this run of the app. A screen still showing one (the Create tab's chat after the app was deleted from My Apps)
     * closes it, so no change is sent to an app that no longer exists (build_refused not_found, 8 in 14 days, all within minutes of
     * a project_deleted by the same person).
     */
    val deletedIds: StateFlow<Set<String>> = _deletedIds.asStateFlow()

    suspend fun deleteProject(id: String, userId: String) {
        api.deleteProject(id, DeleteRequest(userId))
        _deletedIds.value = _deletedIds.value + id
    }

    suspend fun retryProject(id: String, userId: String) {
        api.retryProject(id, DeleteRequest(userId))
    }

    suspend fun browseProjects(
        sort: String = "newest",
        limit: Int = 50,
        search: String? = null
    ): List<Project> {
        val response = api.browseProjects(sort = sort, limit = limit, search = search)
        return response.projects
    }

    suspend fun getSuggestions(): List<Suggestion> {
        val response = api.getSuggestions(lang = AppLanguage.chips())
        return response.suggestions
    }

    suspend fun suggestNewIdeas(): List<Suggestion> {
        val response = api.suggestNewIdeas(SuggestIdeasRequest(AppLanguage.chips()))
        return response.suggestions
    }

    suspend fun saveProject(
        title: String,
        description: String?,
        bundle: String,
        creatorId: String,
        creatorName: String?,
        initialPrompt: String?,
        isPublic: Boolean = true
    ): String? {
        val response = api.saveProject(
            SaveProjectRequest(
                title = title,
                description = description,
                bundle = bundle,
                creatorId = creatorId,
                creatorName = creatorName,
                initialPrompt = initialPrompt,
                isPublic = isPublic
            )
        )
        return response.projectId
    }

    suspend fun forkProject(
        projectId: String,
        userId: String,
        userName: String?,
        newTitle: String?
    ): String? {
        val response = api.forkProject(
            projectId,
            ForkRequest(userId = userId, userName = userName, newTitle = newTitle)
        )
        return response.projectId
    }

    fun generate(
        prompt: String,
        userId: String,
        userName: String? = null,
        referenceImage: String? = null,
        editedPlan: BuildPlan? = null,
        /** "slides" for a deck; null = an app (left out of the request). */
        outputType: String? = null,
        sourceDoc: SourceDoc? = null,
        /** The spreadsheet for outputType "dashboard"; null = left out. */
        dataFile: com.kreativekoala.vibecoder.data.model.DataFile? = null
    ): Flow<SseEvent> {
        val request = GenerateRequest(
            prompt = prompt,
            userId = userId,
            userName = userName,
            referenceImage = referenceImage,
            approvedPlan = editedPlan,
            planEdited = if (editedPlan != null) true else null,
            outputType = outputType,
            sourceDoc = sourceDoc,
            dataFile = dataFile
        )
        val jsonBody = gson.toJson(request)
        return sseStreamReader.stream(
            url = "${Constants.BASE_URL}api/projects/generate",
            jsonBody = jsonBody,
            authToken = getAccessToken()
        )
    }

    fun tweak(
        projectId: String,
        userId: String,
        tweakDescription: String,
        via: String? = null,
        runtimeErrors: List<String> = emptyList(),
        openAnswer: OpenAnswer? = null
    ): Flow<SseEvent> {
        val request = TweakRequest(
            userId = userId,
            tweakDescription = tweakDescription,
            via = via,
            runtimeErrors = runtimeErrors.map(::RuntimeError).takeIf { it.isNotEmpty() },
            openAnswer = openAnswer,
            // the picture chosen in the change box goes with a typed change (or one for a picked element), once
            referenceImage = if (com.kreativekoala.vibecoder.util.ParityFlags.TWEAK_PICTURE && openAnswer == null && runtimeErrors.isEmpty() && (via == null || via == "visual_edit"))
                com.kreativekoala.vibecoder.util.TweakPicture.take() else null
        )
        val jsonBody = gson.toJson(request)
        return TweakRecovery.recovering(
            tweak = sseStreamReader.stream(
                url = "${Constants.BASE_URL}api/projects/$projectId/tweak",
                jsonBody = jsonBody,
                authToken = getAccessToken(),
                requireResult = true
            ),
            versions = { api.getVersions(projectId).let { if (it.unavailable) null else it.versions } },
            bundle = { api.getProject(projectId).project?.bundle }
        )
    }

    /** Watches a change this phone sent and did not see end. */
    fun followChange(projectId: String, userId: String, change: SentChange): Flow<ChangeNews> = ChangeFollow.follow(
        change = change,
        status = { api.getChangeStatus(projectId, ChangeStatusRequest(userId, change.words)) },
        versions = { api.getVersions(projectId).let { if (it.unavailable) null else it.versions } }
    )

    suspend fun sendFeedback(projectId: String, userId: String, rating: String) {
        api.sendFeedback(projectId, FeedbackRequest(userId, rating))
    }

    suspend fun getVersions(projectId: String): List<AppVersion> {
        val response = api.getVersions(projectId)
        return response.versions
    }

    /** Quick edit: one element's text, colours or size saved without AI; every outcome mapped (QuickEdit.send). */
    suspend fun quickEdit(projectId: String, body: QuickEditRequest): com.kreativekoala.vibecoder.ui.preview.QuickEditResult =
        com.kreativekoala.vibecoder.ui.preview.QuickEdit.send { api.quickEdit(projectId, body) }

    suspend fun revertToVersion(projectId: String, sha: String, userId: String): RevertResponse {
        return api.revertToVersion(projectId, sha, RevertRequest(userId))
    }

    suspend fun exportApk(projectId: String, userId: String): ExportApkResponse {
        return api.exportApk(projectId, ExportApkRequest(userId))
    }
}
