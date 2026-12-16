package com.kreativekoala.vibecoder.data.model

import com.google.gson.annotations.SerializedName

/** Visitor analytics of one published app (GET api/projects/{id}/analytics), creator only. Counts and event names, nothing about a visitor. */
data class AppAnalyticsResponse(
    @SerializedName("days") val days: Int? = null,
    @SerializedName("since") val since: String? = null,
    @SerializedName("totals") val totals: AppAnalyticsTotals? = null,
    @SerializedName("events") val events: List<AppAnalyticsEvent>? = null,
    /** Exported Android app (APK) numbers; absent when the server has none. */
    @SerializedName("apk") val apk: AppApkUsage? = null
) {
    /** The APK numbers when every one of them is a count, else null (not shown, rather than shown as zeros). */
    val apkTotals: AppApkTotals? get() = apk?.totals?.takeIf { it.isComplete }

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

data class AppApkUsage(@SerializedName("totals") val totals: AppApkTotals? = null)

/** installs: first opens; active: phones that opened the app in the window; opens: one per phone per day; downloads: APK files handed out. */
data class AppApkTotals(
    @SerializedName("installs") val installs: Int? = null,
    @SerializedName("active") val active: Int? = null,
    @SerializedName("opens") val opens: Int? = null,
    @SerializedName("downloads") val downloads: Int? = null
) {
    val isComplete: Boolean get() = listOf(installs, active, opens, downloads).all { it != null && it >= 0 }
}
