package com.kreativekoala.vibecoder.ui.apps.autopilot

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** An Autopilot notice was tapped: the app's screen brings its Autopilot card into view once, then forgets it. */
object AutopilotLink {
    private val pendingId = MutableStateFlow<String?>(null)
    val pending: StateFlow<String?> = pendingId

    fun offer(projectId: String) { pendingId.value = projectId }

    /** True once for the app the notice was about. A notice for another app stays where it is. */
    fun take(projectId: String): Boolean {
        if (pendingId.value != projectId) return false
        pendingId.value = null
        return true
    }
}
