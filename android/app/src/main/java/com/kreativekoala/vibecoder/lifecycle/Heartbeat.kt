package com.kreativekoala.vibecoder.lifecycle

import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset

/** Device facts attached to the heartbeat. Country is the phone's locale region, not a location. */
data class DeviceFacts(
    val appVersion: String,
    val versionCode: Int,
    val osSdk: Int,
    val model: String,
    val country: String?,
    val lang: String?,
    /** UTC epoch day of PackageInfo.firstInstallTime, or null. Day precision only. */
    val installedDay: Long?,
)

object HeartbeatPayload {
    const val APP = "vibebuild"

    /** How the record came to be sent, so the server can tell the two groups apart: the person pressed Allow (or turned the Account switch on), or saw the one-time notice. */
    const val BASIS_ALLOW = "allow"
    const val BASIS_NOTICE = "notice"

    /** The exact set of keys that can leave the phone in a heartbeat. A unit test pins this list. */
    val KEYS = setOf("app", "iid", "ver", "vc", "os", "model", "sessions", "basis", "country", "lang", "installed_day", "last_screen", "last_error")

    /** The body of POST {base}/v1/heartbeat. Short keys, fixed vocabulary, well under 400 bytes. */
    fun build(state: LifecycleState, facts: DeviceFacts, basis: String): String {
        val o = JSONObject()
            .put("app", APP).put("iid", state.installId)
            .put("ver", facts.appVersion).put("vc", facts.versionCode).put("os", facts.osSdk)
            .put("model", facts.model.take(48)).put("sessions", state.sessions).put("basis", basis)
        facts.country?.takeIf { it.length == 2 }?.let { o.put("country", it.uppercase()) }
        facts.lang?.takeIf { it.length in 2..3 }?.let { o.put("lang", it.lowercase()) }
        facts.installedDay?.let { o.put("installed_day", Instant.ofEpochSecond(it * 86_400L).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
        state.lastScreen?.let { o.put("last_screen", it) }
        state.lastError?.let { o.put("last_error", it) }
        return o.toString()
    }
}
