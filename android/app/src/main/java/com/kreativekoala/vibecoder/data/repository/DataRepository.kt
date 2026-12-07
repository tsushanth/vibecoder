package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.DataOverviewResponse
import com.kreativekoala.vibecoder.data.model.DataPageResponse
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import kotlinx.coroutines.CancellationException
import retrofit2.HttpException
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** What can go wrong with a data call, in the terms the screen needs. Never carries a cell value. */
sealed class DataFailure {
    data object Unauthorized : DataFailure()   // 401: sign in again
    data object Forbidden : DataFailure()      // 403: not the creator, or a table whose rows are not shown
    data object Unavailable : DataFailure()    // 404 or 503: the data view is off or this app has none: show nothing
    data object RateLimited : DataFailure()    // 429
    data object TooLarge : DataFailure()       // 413
    data object Network : DataFailure()
    data object Other : DataFailure()
}

sealed class DataResult<out T> {
    data class Ok<T>(val value: T) : DataResult<T>()
    data class Failed(val failure: DataFailure) : DataResult<Nothing>()
}

/** Seam so the state machine can be unit-tested with a fake. [app] is "published" or "preview"; null lets the server choose. */
interface DataApi {
    suspend fun overview(projectId: String, app: String?, peek: Boolean = false): DataResult<DataOverviewResponse>
    suspend fun page(projectId: String, table: String, page: Int, app: String?): DataResult<DataPageResponse>
    suspend fun deleteRow(projectId: String, table: String, rowId: String, app: String?): DataResult<Unit>
    suspend fun deletePerson(projectId: String, table: String, rowId: String, app: String?): DataResult<Unit>
}

@Singleton
class DataRepository @Inject constructor(
    private val api: VibeBuildApi
) : DataApi {

    override suspend fun overview(projectId: String, app: String?, peek: Boolean) = call { api.getData(projectId, app, if (peek) "1" else null) }

    override suspend fun page(projectId: String, table: String, page: Int, app: String?) =
        call { api.getDataPage(projectId, table, page, app) }

    override suspend fun deleteRow(projectId: String, table: String, rowId: String, app: String?) =
        call { api.deleteDataRow(projectId, table, rowId, app) }

    override suspend fun deletePerson(projectId: String, table: String, rowId: String, app: String?) =
        call { api.deleteDataPerson(projectId, table, rowId, app) }

    private suspend fun <T> call(block: suspend () -> T): DataResult<T> = try {
        DataResult.Ok(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: HttpException) {
        DataResult.Failed(mapHttp(e.code()))
    } catch (e: IOException) {
        DataResult.Failed(DataFailure.Network)
    } catch (e: Exception) {
        DataResult.Failed(DataFailure.Other)
    }

    companion object {
        fun mapHttp(code: Int): DataFailure = when (code) {
            401 -> DataFailure.Unauthorized
            403 -> DataFailure.Forbidden
            404, 503 -> DataFailure.Unavailable
            413 -> DataFailure.TooLarge
            429 -> DataFailure.RateLimited
            else -> DataFailure.Other
        }
    }
}
