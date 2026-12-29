package com.kreativekoala.vibecoder.data.model

import com.google.gson.annotations.SerializedName

data class Project(
    val id: String,
    val title: String,
    val description: String? = null,
    val bundle: String? = null,
    // GET /api/projects/{id} sends camelCase, the list endpoints send snake_case
    @SerializedName(value = "creator_id", alternate = ["creatorId"]) val creatorId: String? = null,
    @SerializedName("creator_name") val creatorName: String? = null,
    @SerializedName(value = "project_type", alternate = ["projectType"]) val projectType: String = "web_app",
    @SerializedName(value = "is_public", alternate = ["isPublic"]) val isPublic: Boolean = true,
    @SerializedName("is_featured") val isFeatured: Boolean = false,
    @SerializedName("play_count") val playCount: Int = 0,
    @SerializedName("view_count") val viewCount: Int = 0,
    @SerializedName("fork_count") val forkCount: Int = 0,
    val rating: Double = 0.0,
    @SerializedName("initial_prompt") val initialPrompt: String? = null,
    @SerializedName("github_repo") val githubRepo: String? = null,
    @SerializedName("tweak_count") val tweakCount: Int = 0,
    @SerializedName("free_tweaks_remaining") val freeTweaksRemaining: Int = 3,
    @SerializedName(value = "published_url", alternate = ["publishedUrl"]) val publishedUrl: String? = null,
    @SerializedName("preview_url") val previewUrl: String? = null,
    @SerializedName("thumbnail_url") val thumbnailUrl: String? = null,
    val status: String? = "ready",
    @SerializedName("parent_project_id") val parentProjectId: String? = null,
    @SerializedName("creation_method") val creationMethod: String? = null,
    @SerializedName("created_at") val createdAt: String? = null,
    @SerializedName("updated_at") val updatedAt: String? = null,
    /** Built from the first option of a question the person left (the server answered it after 30 minutes); they may pick another once. */
    val autoChoice: AutoChoice? = null
)

/** The question behind an automatically answered build: [chosen] is the option that was built, [round] goes back with a new answer. */
data class AutoChoice(
    val question: String = "",
    val options: List<AskOption>? = null,
    val round: Int = 1,
    val chosen: Int = 0,
    val label: String = ""
)

data class ProjectFile(
    val name: String,
    val size: Int? = null,
    val type: String? = null,
    val content: String? = null
)
