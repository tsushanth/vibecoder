package com.kreativekoala.vibecoder.ui.nextstep

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** A tapped idea notice waiting for its app's screen: the app it is about and the notice's signed tap token. */
data class NextStepLinkTap(val projectId: String, val token: String)

/** Holds a tapped idea notice until the app's detail screen is on screen, which then asks the server for the ideas and shows them as chips. */
object NextStepLink {
    private val pendingTap = MutableStateFlow<NextStepLinkTap?>(null)
    val pending: StateFlow<NextStepLinkTap?> = pendingTap

    fun offer(tap: NextStepLinkTap) { pendingTap.value = tap }

    /** The waiting tap for this app, once. A tap for another app stays where it is. */
    fun take(projectId: String): NextStepLinkTap? {
        val t = pendingTap.value ?: return null
        if (t.projectId != projectId) return null
        pendingTap.value = null
        return t
    }
}
