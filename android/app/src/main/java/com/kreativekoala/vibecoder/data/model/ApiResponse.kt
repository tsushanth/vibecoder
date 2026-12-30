package com.kreativekoala.vibecoder.data.model

import com.google.gson.annotations.SerializedName

// --- Auth ---
data class RegisterRequest(
    val userId: String,
    val email: String?,
    val displayName: String?,
    val avatarUrl: String?
)

data class RegisterResponse(
    val success: Boolean,
    val user: User?
)

// --- Projects ---
data class MyProjectsResponse(
    val success: Boolean,
    val projects: List<Project> = emptyList(),
    @SerializedName("totalCount") val totalCount: Int = 0,
    @SerializedName("hasMore") val hasMore: Boolean = false
)

data class ProjectDetailResponse(
    val success: Boolean,
    val project: Project?
)

data class BrowseResponse(
    val success: Boolean,
    val projects: List<Project> = emptyList(),
    @SerializedName("totalCount") val totalCount: Int = 0,
    @SerializedName("hasMore") val hasMore: Boolean = false
)

data class SuggestionsResponse(
    val success: Boolean,
    val suggestions: List<Suggestion> = emptyList()
)

/** Body of POST suggest-ideas: the app language, so the ideas are written in it. */
data class SuggestIdeasRequest(val language: String)

data class Suggestion(
    val label: String,
    val prompt: String
)

data class SaveProjectRequest(
    val title: String,
    val description: String?,
    val bundle: String,
    val creatorId: String,
    val creatorName: String?,
    val initialPrompt: String?,
    val isPublic: Boolean = true
)

data class SaveProjectResponse(
    val success: Boolean,
    @SerializedName("projectId") val projectId: String?
)

data class DeleteRequest(val userId: String)

/** PATCH /api/projects/{id}: whether the project is listed on the public Explore page. */
data class UpdateListingRequest(val userId: String, val isPublic: Boolean)

data class ForkRequest(
    val userId: String,
    val userName: String?,
    val newTitle: String?
)

data class ForkResponse(
    val success: Boolean,
    @SerializedName("projectId") val projectId: String?
)

data class SuccessResponse(val success: Boolean)

/**
 * One next-step event: action = publish_shown | publish_tapped | tweak_shown | tweak_tapped | suggest_shown | suggest_tapped,
 * via = next_step | reminder | next_step_chip, category = games | tools | sites | trackers, slot = which idea.
 * Only for the suggestions chips: [idea] (the id, tapped only) and [count] (how many were shown, shown only).
 */
data class NextStepEventRequest(
    val action: String,
    val via: String,
    val category: String? = null,
    val slot: Int? = null,
    val idea: String? = null,
    val count: Int? = null
)

/** One promotion event: action = impression | tap | dismiss, surface = banner | create_card | post_build | account_row, lang = app language. */
data class PromoEventRequest(val action: String, val surface: String, val lang: String)

/** POST api/events/screen: one of ScreenEvents' screen names and the app version; a closed fail kind or Account action. Nothing else. */
data class ScreenEventRequest(val screen: String, val appVersion: String, val failKind: String? = null, val action: String? = null)

// --- Subscriptions ---
data class SubscriptionStatusResponse(
    val success: Boolean,
    val tier: String = "free",
    val status: String? = null,
    @SerializedName("expiresAt") val expiresAt: String? = null,
    val platform: String? = null,
    val limits: SubscriptionLimits? = null
)

data class VerifyReceiptRequest(
    val userId: String,
    val platform: String = "android",
    val receiptData: String
)

data class VerifyReceiptResponse(
    val success: Boolean,
    val tier: String? = null,
    @SerializedName("expiresAt") val expiresAt: String? = null,
    @SerializedName("productId") val productId: String? = null
)

data class UsageRequest(
    val userId: String,
    val actionType: String,
    val projectId: String? = null
)

data class UsageResponse(
    val success: Boolean,
    val tier: String? = null,
    val used: Int? = null,
    val limit: Int? = null,
    val remaining: Int? = null,
    val unlimited: Boolean = false
)

data class PlansResponse(
    val success: Boolean,
    val plans: List<SubscriptionPlan> = emptyList()
)

// --- Export APK ---
data class ExportApkRequest(
    val userId: String,
    // "link": the server stores the file and answers with a short-lived download link, which the app opens in the browser
    // (the system download and install flow). The server builds from the stored project, so no bundle is sent.
    val delivery: String = "link"
)

data class ExportApkResponse(
    val success: Boolean,
    val apk: String? = null,
    @SerializedName("apkSize") val apkSize: Int? = null,
    @SerializedName("buildTime") val buildTime: Double? = null,
    val downloadUrl: String? = null,
    val expiresAt: String? = null,
    val fileName: String? = null,
    val error: String? = null
)

// --- Deploy ---
data class DeployRequest(
    val userId: String,
    val subdomain: String,
    /** Where the tap was (next_step | reminder | manual), for the publish event. Null leaves it out. */
    val via: String? = null
)

data class DeployResponse(
    val success: Boolean,
    val url: String? = null
)

data class DeployStatusResponse(
    val success: Boolean,
    val deployed: Boolean = false,
    @SerializedName("deploymentId") val deploymentId: String? = null,
    val subdomain: String? = null,
    val url: String? = null,
    @SerializedName("deployedAt") val deployedAt: String? = null,
    @SerializedName("adsEnabled") val adsEnabled: Boolean = false
)

data class AdsToggleRequest(
    val userId: String,
    val enabled: Boolean
)

data class AdsToggleResponse(
    val success: Boolean,
    @SerializedName("adsEnabled") val adsEnabled: Boolean = false
)

// --- Generation ---
data class GenerateRequest(
    val prompt: String,
    val userId: String,
    val userName: String? = null,
    val referenceImage: String? = null,
    val capabilities: List<String> = BUILD_CAPABILITIES,
    /** An outline the person changed before Build (sent with planEdited = true); the server checks it like the request. Null = left out. */
    val approvedPlan: BuildPlan? = null,
    val planEdited: Boolean? = null,
    /** "slides" builds a slide deck instead of an app; null (left out) = an app, as before. */
    val outputType: String? = null,
    /** A document whose text the build uses (the server keeps only the text, never the file); null = left out. */
    val sourceDoc: SourceDoc? = null,
    /** The spreadsheet for outputType "dashboard" (parsed by the server; its rows stay with the dashboard); null = left out. */
    val dataFile: DataFile? = null
)

data class TweakRequest(
    val userId: String,
    val tweakDescription: String,
    /** "suggestion" (an old static idea) or "next_step_chip" (a server suggestion) when the text came from one, else null (typed). */
    val via: String? = null,
    val capabilities: List<String> = TWEAK_CAPABILITIES,
    /** What the app threw in the preview, with a "Fix this"; left out otherwise. */
    val runtimeErrors: List<RuntimeError>? = null,
    /** An answer to an open question (with via "open_question"): the server writes the change itself and does not count it. */
    val openAnswer: OpenAnswer? = null,
    /** A picture sent with this change only (base64, no data: prefix); never stored. Left out otherwise. */
    val referenceImage: String? = null
)

data class RuntimeError(val message: String)

data class FeedbackRequest(
    val userId: String,
    val rating: String
)

/** Body of POST api/projects/{id}/change-status: what became of the change with these words? */
data class ChangeStatusRequest(val userId: String, val tweakDescription: String)

/** [state]: running, applied, unchanged, answered, failed or unknown. */
data class ChangeStatus(
    val success: Boolean = true,
    val state: String = "unknown",
    val notes: BuildNotes? = null,
    val reply: String? = null
)

// --- Versions ---
data class VersionsResponse(
    val success: Boolean,
    val versions: List<AppVersion> = emptyList(),
    /** The history could not be read just now: [versions] being empty says nothing. */
    val unavailable: Boolean = false
)

data class AppVersion(
    val sha: String,
    @SerializedName("shortSha") val shortSha: String = "",
    val message: String = "",
    val date: String = "",
    val author: String = ""
)

data class RevertRequest(val userId: String)

data class RevertResponse(
    val success: Boolean,
    @SerializedName("commitSha") val commitSha: String? = null,
    val bundle: String? = null,
    @SerializedName("bundleSize") val bundleSize: Int? = null
)

data class PushTokenRequest(
    @SerializedName("userId") val userId: String,
    @SerializedName("token") val token: String,
    @SerializedName("platform") val platform: String = "android",
    /** Whether this phone will actually show a notice (Android 13+ needs the permission). Counted, nothing else. */
    @SerializedName("notificationsEnabled") val notificationsEnabled: Boolean? = null
)

data class PushOpenRequest(@SerializedName("kind") val kind: String)

data class SystemStatusResponse(
    val operational: Boolean,
    val message: String? = null,
    @SerializedName("activeBuildCount") val activeBuildCount: Int = 0
)

/** GET api/projects/{id}/security-check (contract: docs of report items 7 and 10). Fields are nullable: Gson fills what is sent. */
data class SecurityCheckResponse(
    val findings: List<SecurityFindingDto>? = null,
    val checked: Boolean = false
)

data class SecurityFindingDto(
    val kind: String? = null,
    val file: String? = null,
    /** Scan v2: "serious" or "warning" (missing from older servers: treated as serious). */
    val severity: String? = null,
    /** Scan v2, serious findings only: the server's fixed change request that "Fix it" sends as a normal change. */
    val fix: SecurityFixDto? = null
)

data class SecurityFixDto(val words: String? = null)

/** GET api/me/build-limits: the same counting that refuses a build when the day's limit is reached. */
data class BuildLimitsResponse(
    val builds: BuildLimitsCount? = null,
    @SerializedName("changesPerProject") val changesPerProject: Int? = null,
    @SerializedName("allFree") val allFree: Boolean = false
)

data class BuildLimitsCount(
    val used: Int? = null,
    val limit: Int? = null,
    val left: Int? = null,
    @SerializedName("resetsAt") val resetsAt: String? = null
)

/** GET api/me/autopilot-credits. */
data class AutopilotCreditsResponse(val credits: AutopilotAccountCredits? = null)

data class AutopilotAccountCredits(
    val plan: String? = null,
    val left: Int? = null,
    val grant: Int? = null,
    @SerializedName("resets_at") val resetsAt: String? = null,
    @SerializedName("free_grant") val freeGrant: Int? = null,
    @SerializedName("pro_grant") val proGrant: Int? = null
)

/**
 * A report of AI-made content (POST api/reports): the project, one of [ContentReport.REASONS], an optional note, and where it was
 * sent from (preview | project | browse | browse_preview). Signed in or not; the server takes the reporter from the token only.
 */
data class ContentReportRequest(
    val projectId: String,
    val reason: String,
    val note: String? = null,
    val surface: String,
    val platform: String = "android"
)

data class ContentReportResponse(val success: Boolean = false, val received: Boolean = false, val duplicate: Boolean = false)
