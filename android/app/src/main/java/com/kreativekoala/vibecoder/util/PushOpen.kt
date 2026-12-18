package com.kreativekoala.vibecoder.util

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** A tapped notification: which app it was about and what kind of notice it was. */
/** [autopilot]: an Autopilot notice (data `autopilot` = "1"), so the app's screen brings its Autopilot card into view. */
data class PushTap(val projectId: String?, val kind: String, val token: String? = null, val autopilot: Boolean = false)

/** Holds a tapped notification until the signed-in main screen can open it. */
object PushOpen {
    const val EXTRA_PROJECT_ID = "projectId" // the server's data keys: a background notice delivers them as intent extras
    const val EXTRA_KIND = "kind"
    const val EXTRA_TOKEN = "t" // a suggestion notice's signed tap token (data field `t`)
    const val EXTRA_AUTOPILOT = "autopilot" // "1" on an Autopilot notice (kind "other")

    private val kinds = setOf("build_ready", "build_failed", "tweak_reminder", "other", com.kreativekoala.vibecoder.data.repository.NextStepPush.KIND)
    private val uuid = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    /** Null unless the extras are those of one of our notices. Any app can start the activity, so nothing else is accepted. */
    fun parse(projectId: String?, kind: String?, token: String? = null, autopilot: String? = null): PushTap? {
        if (kind == null || kind !in kinds) return null
        val id = projectId?.takeIf { uuid.matches(it) }
        // A suggestion notice is only about one app and needs its own token; without both it is not a notice of ours.
        if (kind == com.kreativekoala.vibecoder.data.repository.NextStepPush.KIND) {
            if (id == null || !com.kreativekoala.vibecoder.data.repository.NextStepPush.isToken(token)) return null
            return PushTap(id, kind, token)
        }
        return PushTap(id, kind, autopilot = id != null && kind == "other" && autopilot == "1")
    }

    private val pendingTap = MutableStateFlow<PushTap?>(null)
    val pending: StateFlow<PushTap?> = pendingTap

    fun offer(tap: PushTap?) {
        if (tap != null) pendingTap.value = tap
    }

    /** Returns the waiting tap once. */
    fun take(): PushTap? = pendingTap.value?.also { pendingTap.value = null }
}
