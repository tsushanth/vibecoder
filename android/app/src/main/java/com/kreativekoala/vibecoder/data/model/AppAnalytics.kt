package com.kreativekoala.vibecoder.data.model

import com.google.gson.annotations.SerializedName

/** Visitor analytics of one published app (GET api/projects/{id}/analytics), creator only. Counts and event names, nothing about a visitor. */
data class AppAnalyticsResponse(
    @SerializedName("days") val days: Int? = null,
    @SerializedName("since") val since: String? = null,
    @SerializedName("totals") val totals: AppAnalyticsTotals? = null,
    @SerializedName("events") val events: List<AppAnalyticsEvent>? = null
) {
    /** Gson leaves missing fields null: such an answer is not shown, rather than shown as zeros. */
    val isComplete: Boolean get() = totals?.isComplete == true

    /** At most [max] events with a clean name and a count. */
    fun topEvents(max: Int = 3): List<AppAnalyticsEvent> =
        events.orEmpty().filter { it.name != null && EVENT.matches(it.name) && (it.count ?: -1) >= 0 }.take(max)

    companion object { private val EVENT = Regex("^[a-z0-9_-]{1,40}$") }
}

data class AppAnalyticsTotals(
    @SerializedName("visitors") val visitors: Int? = null,
    @SerializedName("pageviews") val pageviews: Int? = null,
    @SerializedName("returning") val returning: Int? = null,
    @SerializedName("signups") val signups: Int? = null
) {
    val isComplete: Boolean get() = listOf(visitors, pageviews, returning, signups).all { it != null && it >= 0 }
}

data class AppAnalyticsEvent(
    @SerializedName("name") val name: String? = null,
    @SerializedName("count") val count: Int? = null
)
