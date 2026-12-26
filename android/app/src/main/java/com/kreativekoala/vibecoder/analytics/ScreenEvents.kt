package com.kreativekoala.vibecoder.analytics

import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.data.model.ScreenEventRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Which parts of the app people open (2026-12-26): the Apps, Browse and Account tabs, and an app opened from Browse. One small
 * event to our own API (POST api/events/screen, stored in app_events as apps_tab_opened / browse_opened / account_opened /
 * browse_app_opened) with the screen name and the app version only: never a project id, name or any text. Signed-in only (the
 * API refuses anything else), fire and forget on a background thread, every failure silent. The Create tab is not reported here:
 * the build events already count it.
 */
object ScreenEvents {
    const val APPS = "apps"
    const val BROWSE = "browse"
    const val BROWSE_APP = "browse_app"
    const val ACCOUNT = "account"

    /** MainScreen's tab order: apps, create, browse, account. Create (1) and unknown indexes report nothing. */
    fun forTab(index: Int): String? = when (index) {
        0 -> APPS
        2 -> BROWSE
        3 -> ACCOUNT
        else -> null
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var api: VibeBuildApi? = null

    /** Called once from Application.onCreate. Until then every call is a no-op. */
    fun init(api: VibeBuildApi) { this.api = api }

    fun send(screen: String) {
        val client = api ?: return
        scope.launch {
            try { client.screenEvent(ScreenEventRequest(screen, BuildConfig.VERSION_NAME)) } catch (_: Exception) { }
        }
    }
}
