package com.kreativekoala.vibecoder.data.remote

import com.kreativekoala.vibecoder.data.model.ProjectSuggestionSettings
import com.kreativekoala.vibecoder.data.model.SuccessResponse
import com.kreativekoala.vibecoder.data.model.SuggestionOpenRequest
import com.kreativekoala.vibecoder.data.model.SuggestionOpened
import com.kreativekoala.vibecoder.data.model.SuggestionSaved
import com.kreativekoala.vibecoder.data.model.SuggestionSettings
import com.kreativekoala.vibecoder.data.model.SuggestionToggleRequest
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.PUT
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/** The next-step suggestion notices: the two switches, the stop actions on a notice and the tap record. Server side: docs/next-steps-notifications.md. */
interface SuggestionApi {
    @GET("api/suggestions/settings")
    suspend fun getSettings(): SuggestionSettings

    @PUT("api/suggestions/settings")
    suspend fun putSettings(@Body body: SuggestionToggleRequest): SuggestionSaved

    @GET("api/suggestions/projects/{id}")
    suspend fun getProject(@Path("id") id: String): ProjectSuggestionSettings

    @PUT("api/suggestions/projects/{id}")
    suspend fun putProject(@Path("id") id: String, @Body body: SuggestionToggleRequest): SuggestionSaved

    /** "Stop for this app" on a notice. The signed token (data field `ts`) is the only credential, as in the email link. */
    @POST("api/suggestions/stop-project")
    suspend fun stopProject(@Query("t") token: String, @Query("via") via: String = "push"): retrofit2.Response<Unit>

    /** "Stop all" on a notice (data field `ta`). Also turns the account switch off. */
    @POST("api/suggestions/unsubscribe")
    suspend fun stopAll(@Query("t") token: String, @Query("via") via: String = "push"): retrofit2.Response<Unit>

    /** The notice was tapped (data field `t`): records the first tap and returns the ideas it carried. */
    @POST("api/suggestions/opened")
    suspend fun opened(@Body body: SuggestionOpenRequest): SuggestionOpened
}
