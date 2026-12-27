package com.kreativekoala.vibecoder.analytics

import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.data.model.ScreenEventRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.ui.preview.PreviewLoadTracker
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
 *
 * Outcomes (2026-12-27), on the same route: the live preview page loaded or failed to load (with a closed fail kind, see
 * [PreviewLoadTracker]), an Account action finished (closed list [ACCOUNT_ACTIONS]) or an account deletion failed. Debug builds send
 * nothing.
 */
object ScreenEvents {
    const val APPS = "apps"
    const val BROWSE = "browse"
    const val BROWSE_APP = "browse_app"
    const val ACCOUNT = "account"
    const val PREVIEW_LOADED = "preview_loaded"
    const val PREVIEW_LOAD_FAILED = "preview_load_failed"
    const val ACCOUNT_ACTION = "account_action"
    const val ACCOUNT_DELETE_FAILED = "account_delete_failed"

    // Account actions (the server's ACCOUNT_ACTIONS in backend/lib/appEvents.js).
    const val ACTION_MANAGE_PLAN = "manage_plan"
    const val ACTION_LANGUAGE = "language"
    const val ACTION_TELEGRAM = "telegram"
    const val ACTION_FEEDBACK = "feedback"
    const val ACTION_RATE = "rate"
    const val ACTION_SIGN_OUT = "sign_out"
    val ACCOUNT_ACTIONS = setOf(ACTION_MANAGE_PLAN, ACTION_LANGUAGE, ACTION_TELEGRAM, ACTION_FEEDBACK, ACTION_RATE, ACTION_SIGN_OUT)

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

    /** Test hook: replaces the debug-build check. */
    @Volatile internal var enabled: Boolean = !BuildConfig.DEBUG

    /** What goes to the API for [screen]; null when nothing should be sent (an action off the list). Kept apart so it is tested. */
    internal fun request(screen: String, failKind: String? = null, action: String? = null): ScreenEventRequest? = when (screen) {
        PREVIEW_LOAD_FAILED -> ScreenEventRequest(screen, BuildConfig.VERSION_NAME, failKind = failKind?.takeIf { it in PreviewLoadTracker.FAIL_KINDS })
        ACCOUNT_ACTION -> action?.takeIf { it in ACCOUNT_ACTIONS }?.let { ScreenEventRequest(screen, BuildConfig.VERSION_NAME, action = it) }
        else -> ScreenEventRequest(screen, BuildConfig.VERSION_NAME)
    }

    fun send(screen: String, failKind: String? = null) {
        val client = api ?: return
        if (!enabled) return
        val body = request(screen, failKind) ?: return
        scope.launch {
            try { client.screenEvent(body) } catch (_: Exception) { }
        }
    }

    /** An Account action finished. */
    fun accountAction(action: String) {
        val client = api ?: return
        if (!enabled) return
        val body = request(ACCOUNT_ACTION, action = action) ?: return
        scope.launch { try { client.screenEvent(body) } catch (_: Exception) { } }
    }
}
