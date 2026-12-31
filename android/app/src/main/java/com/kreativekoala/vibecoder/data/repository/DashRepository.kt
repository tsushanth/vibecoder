package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.DataFile
import com.kreativekoala.vibecoder.data.model.DataReplaceRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import kotlinx.coroutines.CancellationException
import retrofit2.HttpException
import javax.inject.Inject
import javax.inject.Singleton

/** How "Replace data" ended. [bundle] is the new app (for a preview already on screen); null when not sent. */
sealed class DashReplaceResult {
    data class Ok(val bundle: String?) : DashReplaceResult()
    data class Refused(val problem: DashRules.Problem) : DashReplaceResult()
}

/** Seam for unit tests. */
interface DashApi {
    /** True when the project is a dashboard; false when not, or while the server's switch is off; null when it could not be asked. */
    suspend fun isDashboard(projectId: String): Boolean?
    suspend fun replace(projectId: String, file: DataFile): DashReplaceResult
}

@Singleton
class DashRepository @Inject constructor(private val api: VibeBuildApi) : DashApi {

    override suspend fun isDashboard(projectId: String): Boolean? = try {
        api.getDashboardInfo(projectId).isDashboard == true
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        if (e.code() == 404 || e.code() == 403) false else null
    } catch (e: Exception) {
        null
    }

    override suspend fun replace(projectId: String, file: DataFile): DashReplaceResult = try {
        val r = api.replaceDashboardData(projectId, DataReplaceRequest(file))
        if (r.success == true) DashReplaceResult.Ok(r.bundle) else DashReplaceResult.Refused(DashRules.Problem.SAVE)
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        // only the status and the server's short code are read, never its text
        DashReplaceResult.Refused(DashRules.replaceProblem(e.code(), PlanRetry.codeOf(runCatching { e.response()?.errorBody()?.string() }.getOrNull())))
    } catch (e: Exception) {
        DashReplaceResult.Refused(DashRules.Problem.SAVE)
    }
}
