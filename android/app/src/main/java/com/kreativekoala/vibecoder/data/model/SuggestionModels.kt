package com.kreativekoala.vibecoder.data.model

import com.google.gson.annotations.SerializedName

/** GET /api/suggestions/settings. [available] is false until the server has the setting (nothing to show yet). */
data class SuggestionSettings(
    @SerializedName("enabled") val enabled: Boolean? = null,
    @SerializedName("available") val available: Boolean? = null
)

/** GET /api/suggestions/projects/{id}. [accountEnabled] false means the account switch is off and wins over [enabled]. */
data class ProjectSuggestionSettings(
    @SerializedName("enabled") val enabled: Boolean? = null,
    @SerializedName("accountEnabled") val accountEnabled: Boolean? = null,
    @SerializedName("available") val available: Boolean? = null
)

data class SuggestionToggleRequest(@SerializedName("enabled") val enabled: Boolean)

data class SuggestionSaved(
    @SerializedName("success") val success: Boolean? = null,
    @SerializedName("enabled") val enabled: Boolean? = null
)

/** The signed token of a notification (its `t` data field) sent to record the first tap. */
data class SuggestionOpenRequest(@SerializedName("t") val t: String)

/** The ideas the notification carried (ids from the closed list), or none when a switch was turned off since. */
data class SuggestionOpened(
    @SerializedName("success") val success: Boolean? = null,
    @SerializedName("recorded") val recorded: Boolean? = null,
    @SerializedName("ideas") val ideas: List<String>? = null
)
