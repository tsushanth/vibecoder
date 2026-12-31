package com.kreativekoala.vibecoder.data.remote

import com.kreativekoala.vibecoder.data.model.*
import retrofit2.http.*

interface VibeBuildApi {

    // Auth
    @POST("api/auth/register")
    suspend fun register(@Body body: RegisterRequest): RegisterResponse

    /** Deletes the signed-in user's account and data. The backend checks the bearer token, not the id in the body. */
    @HTTP(method = "DELETE", path = "api/auth/account", hasBody = true)
    suspend fun deleteAccount(@Body body: DeleteRequest): SuccessResponse

    // Projects
    @GET("api/projects/my")
    suspend fun getMyProjects(
        @Query("userId") userId: String,
        @Query("limit") limit: Int = 50,
        @Query("offset") offset: Int = 0,
        /** This app can show a build that is waiting for an answer (status "question"), so the list includes it. */
        @Query("ask") ask: Int = 1
    ): MyProjectsResponse

    @GET("api/projects/{id}")
    suspend fun getProject(@Path("id") id: String): ProjectDetailResponse

    /** Lists or unlists the project on Explore. Only the creator may call it. */
    @PATCH("api/projects/{id}")
    suspend fun setListing(
        @Path("id") id: String,
        @Body body: UpdateListingRequest
    ): SuccessResponse

    @HTTP(method = "DELETE", path = "api/projects/{id}", hasBody = true)
    suspend fun deleteProject(
        @Path("id") id: String,
        @Body body: DeleteRequest
    ): SuccessResponse

    @GET("api/projects/browse")
    suspend fun browseProjects(
        @Query("sort") sort: String = "newest",
        @Query("limit") limit: Int = 50,
        @Query("offset") offset: Int = 0,
        @Query("search") search: String? = null
    ): BrowseResponse

    @GET("api/projects/suggestions")
    suspend fun getSuggestions(@Query("count") count: Int = 6, @Query("lang") lang: String? = null): SuggestionsResponse

    @POST("api/projects/suggest-ideas")
    suspend fun suggestNewIdeas(@Body body: SuggestIdeasRequest): SuggestionsResponse

    /** Live build progress. Backend may not implement this yet (404 -> caller falls back to polling). */
    @GET("api/projects/{id}/progress")
    suspend fun getProgress(
        @Path("id") id: String,
        /** This app can show a question, the builder's notes and a reply in words (see BUILD_CAPABILITIES). */
        @Query("ask") ask: Int = 1,
        @Query("notes") notes: Int = 1,
        @Query("answer") answer: Int = 1,
        @Query("nextSteps") nextSteps: Int = 1,
        @Query("openQuestions") openQuestions: Int = 1,
        @Query("selfTest") selfTest: Int = 1
    ): ProjectProgress

    /** Keeps the recommended answer to an open question: nothing changes in the app. */
    @POST("api/projects/{id}/open-questions/{qid}/keep")
    suspend fun keepOpenQuestion(@Path("id") id: String, @Path("qid") qid: String, @Body body: OpenKeepRequest): OpenQuestionsResponse

    /** Answers the question a build came back with; the same project then builds. */
    @POST("api/projects/{id}/answer")
    suspend fun answerQuestion(@Path("id") id: String, @Body body: AnswerRequest): SuccessResponse

    /** Optional "plan before build" step. */
    @POST("api/projects/plan")
    suspend fun planProject(@Body body: PlanRequest): PlanResponse

    /** Which build modes the server offers (public). 404 until the server has the route: read as both off (BuildModes). */
    @GET("api/projects/modes")
    suspend fun getModes(): ModesResponse

    /** Quick edit (bearer, owner only): text, colours or size of one element written straight into the app's HTML, no AI.
     *  409 not_editable, 502 save_failed, 503 busy; 404 while the server's switch is off. */
    @POST("api/projects/{id}/quick-edit")
    suspend fun quickEdit(@Path("id") id: String, @Body body: QuickEditRequest): QuickEditResponse

    /** Whether a project is a dashboard (bearer, owner only); 404 while the server's DATA_DASH_ENABLED switch is off. */
    @GET("api/projects/{id}/dashboard")
    suspend fun getDashboardInfo(@Path("id") id: String): DashboardInfoResponse

    /** Replace data: a new spreadsheet for a dashboard (bearer, owner only). 400/413 data_* codes, 409 columns_changed / not_a_dashboard,
     *  502 save_failed, 503 busy; 404 while the switch is off. */
    @POST("api/projects/{id}/data")
    suspend fun replaceDashboardData(@Path("id") id: String, @Body body: DataReplaceRequest): DataReplaceResponse

    /** Download for Google Play: the saved or default package name (bearer, owner only); 404 while AAB_EXPORT_ENABLED is off. */
    @GET("api/projects/{id}/export-aab")
    suspend fun getAabInfo(@Path("id") id: String): AabInfoResponse

    /** Whether a project is a slide deck (bearer). */
    @GET("api/projects/{id}/slides")
    suspend fun getSlidesInfo(@Path("id") id: String): SlidesInfoResponse

    /** The deck as a PowerPoint file (bearer, owner only). */
    @Streaming
    @GET("api/projects/{id}/slides.pptx")
    suspend fun downloadSlidesPptx(@Path("id") id: String): okhttp3.ResponseBody

    /** The deck as a PDF (bearer, owner only); 502 pdf_failed / 503 busy when it cannot be printed now. */
    @Streaming
    @GET("api/projects/{id}/slides.pdf")
    suspend fun downloadSlidesPdf(@Path("id") id: String): okhttp3.ResponseBody

    @POST("api/projects/save")
    suspend fun saveProject(@Body body: SaveProjectRequest): SaveProjectResponse

    @POST("api/projects/{id}/retry")
    suspend fun retryProject(
        @Path("id") id: String,
        @Body body: DeleteRequest
    ): SuccessResponse

    @POST("api/projects/{id}/feedback")
    suspend fun sendFeedback(
        @Path("id") id: String,
        @Body body: FeedbackRequest
    ): SuccessResponse

    @POST("api/projects/{id}/fork")
    suspend fun forkProject(
        @Path("id") id: String,
        @Body body: ForkRequest
    ): ForkResponse

    @GET("api/projects/{id}/versions")
    suspend fun getVersions(
        @Path("id") id: String,
        @Query("limit") limit: Int = 20
    ): VersionsResponse

    @POST("api/projects/{id}/revert/{sha}")
    suspend fun revertToVersion(
        @Path("id") id: String,
        @Path("sha") sha: String,
        @Body body: RevertRequest
    ): RevertResponse

    /** What became of a change that was sent before the app was closed (owner only, identity from the access token). */
    @POST("api/projects/{id}/change-status")
    suspend fun getChangeStatus(@Path("id") id: String, @Body body: ChangeStatusRequest): ChangeStatus

    // Subscriptions
    @GET("api/subscriptions/status")
    suspend fun getSubscriptionStatus(
        @Query("userId") userId: String
    ): SubscriptionStatusResponse

    @POST("api/subscriptions/verify")
    suspend fun verifyReceipt(@Body body: VerifyReceiptRequest): VerifyReceiptResponse

    @POST("api/subscriptions/usage")
    suspend fun recordUsage(@Body body: UsageRequest): UsageResponse

    @GET("api/subscriptions/plans")
    suspend fun getPlans(): PlansResponse

    /** Plan first for a long change: the steps to approve (creator only, own token). Any failure = make the change directly. */
    @POST("api/projects/{id}/change-plan")
    suspend fun changePlan(@Path("id") id: String, @Body body: ChangePlanRequest): ChangePlanResponse

    /** Checkpoints: an older version's files for a preview (creator only; 404 while the server switch is off). */
    @GET("api/projects/{id}/versions/{sha}/bundle")
    suspend fun getVersionBundle(@Path("id") id: String, @Path("sha") sha: String): VersionBundleResponse

    /** Project knowledge: the maker's standing instructions, sent by the server with every change (creator only, own token). */
    @GET("api/projects/{id}/knowledge")
    suspend fun getKnowledge(@Path("id") id: String, @Query("userId") userId: String): KnowledgeResponse

    @PUT("api/projects/{id}/knowledge")
    suspend fun putKnowledge(@Path("id") id: String, @Body body: KnowledgeRequest): KnowledgeResponse

    // Code view and ZIP of a project's current files (creator only, identity from the access token; 404 while the server switch is off)
    @GET("api/projects/{id}/code")
    suspend fun getCode(@Path("id") id: String): CodeListingResponse

    @Streaming
    @GET("api/projects/{id}/download")
    suspend fun downloadCode(@Path("id") id: String): okhttp3.ResponseBody

    // Creator keys for a generated app (owner only, identity from the access token; values are write-only)
    @GET("api/projects/{id}/secrets")
    suspend fun getSecrets(@Path("id") id: String): SecretsResponse

    @PUT("api/projects/{id}/secrets/{name}")
    suspend fun setSecret(
        @Path("id") id: String,
        @Path("name") name: String,
        @Body body: SecretValueRequest
    )

    @DELETE("api/projects/{id}/secrets/{name}")
    suspend fun deleteSecret(@Path("id") id: String, @Path("name") name: String)

    // Stripe Connect for a creator's app (owner only; 404 connect_disabled while the server switch is off)
    @POST("api/projects/{id}/stripe-connect/start")
    suspend fun startStripeConnect(@Path("id") id: String, @Body body: StripeConnectStartRequest): StripeConnectStartResponse

    @DELETE("api/projects/{id}/stripe-connect")
    suspend fun disconnectStripeConnect(@Path("id") id: String)

    // What a published app collected, for its creator only (identity from the access token; answers 404 while the server switch is off)
    @GET("api/projects/{id}/data")
    suspend fun getData(@Path("id") id: String, @Query("app") app: String?, @Query("peek") peek: String?): DataOverviewResponse

    @GET("api/projects/{id}/data/{table}")
    suspend fun getDataPage(@Path("id") id: String, @Path("table") table: String, @Query("page") page: Int, @Query("app") app: String?): DataPageResponse

    @DELETE("api/projects/{id}/data/{table}/rows/{rowId}")
    suspend fun deleteDataRow(@Path("id") id: String, @Path("table") table: String, @Path("rowId") rowId: String, @Query("app") app: String?)

    @DELETE("api/projects/{id}/data/{table}/people/{rowId}")
    suspend fun deleteDataPerson(@Path("id") id: String, @Path("table") table: String, @Path("rowId") rowId: String, @Query("app") app: String?)

    // Export APK
    @POST("api/projects/{id}/export-apk")
    suspend fun exportApk(
        @Path("id") id: String,
        @Body body: ExportApkRequest
    ): ExportApkResponse

    // Deploy
    @POST("api/deploy/{projectId}/deploy")
    suspend fun deploy(
        @Path("projectId") id: String,
        @Body body: DeployRequest
    ): DeployResponse

    @GET("api/deploy/{projectId}/deploy")
    suspend fun getDeployStatus(
        @Path("projectId") id: String
    ): DeployStatusResponse

    @POST("api/deploy/{projectId}/ads")
    suspend fun toggleAds(
        @Path("projectId") id: String,
        @Body body: AdsToggleRequest
    ): AdsToggleResponse

    @HTTP(method = "DELETE", path = "api/deploy/{projectId}/deploy", hasBody = true)
    suspend fun undeploy(
        @Path("projectId") id: String,
        @Body body: DeleteRequest
    ): SuccessResponse

    // Custom domains (Pro)
    @POST("api/domains/{deploymentId}/add")
    suspend fun addDomain(
        @Path("deploymentId") id: String,
        @Body body: AddDomainRequest
    ): AddDomainResponse

    @POST("api/domains/{deploymentId}/verify")
    suspend fun verifyDomain(
        @Path("deploymentId") id: String,
        @Body body: VerifyDomainRequest
    ): VerifyDomainResponse

    @GET("api/domains/{deploymentId}")
    suspend fun getDomain(
        @Path("deploymentId") id: String,
        @Query("userId") userId: String
    ): DomainInfoResponse

    @HTTP(method = "DELETE", path = "api/domains/{deploymentId}", hasBody = true)
    suspend fun removeDomain(
        @Path("deploymentId") id: String,
        @Body body: VerifyDomainRequest
    ): RemoveDomainResponse

    // Push token registration
    @POST("api/auth/push-token")
    suspend fun registerPushToken(@Body body: PushTokenRequest): SuccessResponse

    /** A notification was tapped (a count only). */
    @POST("api/events/push-open")
    suspend fun pushOpened(@Body body: PushOpenRequest): SuccessResponse

    /** Visit counts for the signed-in creator's published apps. */
    @GET("api/visits")
    suspend fun getVisits(): VisitsResponse

    /** Security findings of the project's current code (shown on the publish card; information only, never blocks). Creator only. */
    @GET("api/projects/{id}/security-check")
    suspend fun securityCheck(@Path("id") id: String): SecurityCheckResponse

    /** Builds used and left today, for the plain-words line on the Create screen. */
    @GET("api/me/build-limits")
    suspend fun buildLimits(): BuildLimitsResponse

    /** This account's Autopilot credits; credits is null while the server's Pro gate is off (then the app says nothing about credits). */
    @GET("api/me/autopilot-credits")
    suspend fun autopilotCredits(): AutopilotCreditsResponse

    /** Visitor analytics of one published app (page views, unique and returning visitors, sign-ups, top events), creator only. */
    @GET("api/projects/{id}/analytics")
    suspend fun getAppAnalytics(@Path("id") id: String, @Query("days") days: Int): AppAnalyticsResponse

    // Autopilot (docs/AUTOPILOT.md), creator only: { available:false } while it is off for this account.
    @GET("api/projects/{id}/autopilot")
    suspend fun getAutopilot(@Path("id") id: String): AutopilotStatusDto

    @PUT("api/projects/{id}/autopilot")
    suspend fun setAutopilot(@Path("id") id: String, @Body body: AutopilotSettingRequest): AutopilotSettingResponse

    /** 202: the change runs in the background (status making); poll getAutopilot. */
    @POST("api/projects/{id}/autopilot/proposals/{pid}/approve")
    suspend fun approveAutopilot(@Path("id") id: String, @Path("pid") proposalId: String): AutopilotProposalResponse

    @POST("api/projects/{id}/autopilot/proposals/{pid}/skip")
    suspend fun skipAutopilot(@Path("id") id: String, @Path("pid") proposalId: String): AutopilotProposalResponse

    /** 409 { code: later_changes } when later changes would be undone too; repeat with confirm = true. */
    @POST("api/projects/{id}/autopilot/proposals/{pid}/undo")
    suspend fun undoAutopilot(@Path("id") id: String, @Path("pid") proposalId: String, @Body body: AutopilotUndoRequest): AutopilotProposalResponse

    /** Win-back offer (Google Play offer tagged winback14): show it only when eligible. eligible is false whenever the server's Pro gate is off. */
    @GET("api/offers/winback")
    suspend fun getWinbackOffer(): WinbackEligibilityResponse

    /** One step of the win-back offer (offer_shown, offer_clicked, offer_accepted, offer_dismissed, purchase_failed). Answers 204. */
    @POST("api/offers/winback/events")
    suspend fun winbackEvent(@Body body: WinbackEventRequest): retrofit2.Response<Unit>

    /** Usage count for the Telegram promotion (impression / tap / dismiss on one surface). Fire and forget, see PromoEvents. */
    @POST("api/events/promo")
    suspend fun promoEvent(@Body body: PromoEventRequest): SuccessResponse

    /** A main tab (apps, browse, account) or an app from Browse (browse_app) was opened. Fire and forget, see ScreenEvents. */
    @POST("api/events/screen")
    suspend fun screenEvent(@Body body: com.kreativekoala.vibecoder.data.model.ScreenEventRequest): SuccessResponse

    /** Counts for the next-step card after a build (publish / tweak shown and tapped). Fire and forget, see NextStepEvents. */
    @POST("api/events/next-step")
    suspend fun nextStepEvent(@Body body: NextStepEventRequest): SuccessResponse

    /** The export download link was opened in the browser (a count only), see ApkExport. */
    @POST("api/events/export-opened")
    suspend fun exportOpened(): SuccessResponse

    /** Reports AI-made content (Play's AI-generated content policy): see ui/report/ReportContent.kt. */
    @POST("api/reports")
    suspend fun reportContent(@Body body: ContentReportRequest): ContentReportResponse

    /** The preview showed an error the app threw (a count only), see NextStepEvents. */
    @POST("api/events/preview-error")
    suspend fun previewErrorShown(): SuccessResponse

    // System status (for maintenance banner)
    @GET("api/status")
    suspend fun getSystemStatus(): SystemStatusResponse

    // Health
    @GET("api/health")
    suspend fun healthCheck(): SuccessResponse
}
