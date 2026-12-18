package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.ProjectSuggestionSettings
import com.kreativekoala.vibecoder.data.model.SuggestionOpenRequest
import com.kreativekoala.vibecoder.data.model.SuggestionSettings
import com.kreativekoala.vibecoder.data.model.SuggestionToggleRequest
import com.kreativekoala.vibecoder.data.remote.SuggestionApi
import com.kreativekoala.vibecoder.ui.nextstep.NextStepIdeas
import kotlinx.coroutines.CancellationException
import javax.inject.Inject
import javax.inject.Singleton

/** What a notice's "stop" button turns off. */
enum class SuggestionStop { THIS_APP, ALL }

/**
 * The two suggestion switches and the actions on a suggestion notice. Every call is extra: a failure gives null / false / no ideas and the
 * screen stays as it was, nothing here throws (except a cancelled coroutine).
 */
@Singleton
class SuggestionRepository @Inject constructor(private val api: SuggestionApi) {

    /** The account switch, or null when it cannot be read or the server does not have the setting yet. */
    suspend fun account(): Boolean? = guard {
        val s: SuggestionSettings = api.getSettings()
        if (s.available == true) s.enabled != false else null
    }

    /** This app's switch and whether the account switch overrides it, or null when unknown. */
    suspend fun project(projectId: String): ProjectSwitch? {
        if (!isUuid(projectId)) return null
        return guard {
            val s: ProjectSuggestionSettings = api.getProject(projectId)
            if (s.available == true) ProjectSwitch(enabled = s.enabled != false, accountEnabled = s.accountEnabled != false) else null
        }
    }

    /** The saved value, or null when it was not saved (the switch goes back and says so). */
    suspend fun saveAccount(enabled: Boolean): Boolean? = guard {
        val r = api.putSettings(SuggestionToggleRequest(enabled))
        if (r.success == true) r.enabled == true else null
    }

    suspend fun saveProject(projectId: String, enabled: Boolean): Boolean? {
        if (!isUuid(projectId)) return null
        return guard {
            val r = api.putProject(projectId, SuggestionToggleRequest(enabled))
            if (r.success == true) r.enabled == true else null
        }
    }

    /** True when the server accepted the stop. [token] is the notice's own signed token for that scope. */
    suspend fun stop(what: SuggestionStop, token: String): Boolean {
        if (!NextStepPush.isToken(token)) return false
        return guard {
            val r = when (what) {
                SuggestionStop.THIS_APP -> api.stopProject(token)
                SuggestionStop.ALL -> api.stopAll(token)
            }
            r.isSuccessful
        } ?: false
    }

    /** Records the first tap and returns the idea ids the notice carried, only ids this app has text for (at most 3). */
    suspend fun opened(token: String): List<String> {
        if (!NextStepPush.isToken(token)) return emptyList()
        return guard { api.opened(SuggestionOpenRequest(token)).ideas } ?.let(NextStepPush::knownIdeas) ?: emptyList()
    }

    private suspend fun <T> guard(block: suspend () -> T?): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private fun isUuid(s: String) = NextStepPush.isUuid(s)
}

data class ProjectSwitch(val enabled: Boolean, val accountEnabled: Boolean)

/** The data fields of a suggestion notice (FCM data only) and what is accepted from them. Any other app can start our activity, so nothing is taken on trust. */
data class NextStepNotice(val projectId: String, val ideas: List<String>, val open: String, val stopProject: String, val stopAll: String)

object NextStepPush {
    const val KIND = "next_step_suggest"
    private val uuid = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    private val token = Regex("^[A-Za-z0-9_.~-]{20,700}$")

    fun isUuid(s: String?) = s != null && uuid.matches(s)
    fun isToken(s: String?) = s != null && token.matches(s)

    /** Ids on the app's closed list only, no repeats, at most 3, in the given order. */
    fun knownIdeas(raw: List<String>?): List<String> =
        (raw ?: emptyList()).filter { it in NextStepIdeas.ids }.distinct().take(3)

    /** Null unless every field is well formed: a notice with a missing or odd field is not shown. */
    fun parse(data: Map<String, String>): NextStepNotice? {
        val projectId = data["projectId"]?.takeIf(::isUuid) ?: return null
        val ideas = knownIdeas(data["ideas"]?.split(',')?.map { it.trim() })
        if (ideas.isEmpty()) return null
        val open = data["t"]?.takeIf(::isToken) ?: return null
        val ts = data["ts"]?.takeIf(::isToken) ?: return null
        val ta = data["ta"]?.takeIf(::isToken) ?: return null
        return NextStepNotice(projectId, ideas, open, ts, ta)
    }
}
