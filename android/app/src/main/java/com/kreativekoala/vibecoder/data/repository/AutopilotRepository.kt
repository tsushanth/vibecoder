package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.Autopilot
import com.kreativekoala.vibecoder.data.model.AutopilotSettingRequest
import com.kreativekoala.vibecoder.data.model.AutopilotStatus
import com.kreativekoala.vibecoder.data.model.AutopilotUndoRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import kotlinx.coroutines.CancellationException
import retrofit2.HttpException
import javax.inject.Inject
import javax.inject.Singleton

/** One Autopilot call's outcome: done, the card must hide (signed out, not the creator, switched off), or failed with the server's short code. */
sealed class AutopilotCall<out T> {
    data class Ok<T>(val value: T) : AutopilotCall<T>()
    data object Hidden : AutopilotCall<Nothing>()
    data class Failed(val code: String?) : AutopilotCall<Nothing>()
}

/** Seam so the card's state machine can be unit-tested with a fake. Status Ok(null) means available:false. */
interface AutopilotApi {
    suspend fun status(projectId: String): AutopilotCall<AutopilotStatus?>
    suspend fun configure(projectId: String, enabled: Boolean?, goal: String?, lang: String?): AutopilotCall<Unit>
    suspend fun approve(projectId: String, proposalId: String): AutopilotCall<Unit>
    suspend fun skip(projectId: String, proposalId: String): AutopilotCall<Unit>
    suspend fun undo(projectId: String, proposalId: String, confirm: Boolean): AutopilotCall<Unit>
}

@Singleton
class AutopilotRepository @Inject constructor(private val api: VibeBuildApi) : AutopilotApi {
    override suspend fun status(projectId: String) = call(hideOnHttp = true) { Autopilot.parseStatus(api.getAutopilot(projectId)) }

    override suspend fun configure(projectId: String, enabled: Boolean?, goal: String?, lang: String?) =
        call { api.setAutopilot(projectId, AutopilotSettingRequest(enabled, goal, lang)); Unit }

    override suspend fun approve(projectId: String, proposalId: String) = call { api.approveAutopilot(projectId, proposalId); Unit }

    override suspend fun skip(projectId: String, proposalId: String) = call { api.skipAutopilot(projectId, proposalId); Unit }

    override suspend fun undo(projectId: String, proposalId: String, confirm: Boolean) =
        call { api.undoAutopilot(projectId, proposalId, AutopilotUndoRequest(if (confirm) true else null)); Unit }

    private suspend fun <T> call(hideOnHttp: Boolean = false, block: suspend () -> T): AutopilotCall<T> = try {
        AutopilotCall.Ok(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        val code = Autopilot.codeFromBody(runCatching { e.response()?.errorBody()?.string() }.getOrNull())
        // Loading: 401/403/404/503 hide the card (as on the web). An action keeps the card and shows the code's words.
        if (hideOnHttp && Autopilot.hidesCard(e.code())) AutopilotCall.Hidden else AutopilotCall.Failed(code)
    } catch (e: Exception) {
        AutopilotCall.Failed(null)
    }
}
