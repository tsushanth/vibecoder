package com.kreativekoala.vibecoder.data.local

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Apps the server said no longer exist (a change answered 404: deleted on the web or another phone). Kept off the Apps list for
 * the rest of this process, even if a list read that started earlier still returns them. Ids only, in memory only.
 */
object GoneProjects {
    private val _ids = MutableStateFlow<Set<String>>(emptySet())
    val ids: StateFlow<Set<String>> = _ids.asStateFlow()

    fun mark(projectId: String) = _ids.update { it + projectId }

    /**
     * One message waiting to be shown: a change was sent to an app the server no longer has, and its screen closed. The app-wide
     * snackbar (VibeBuildNavGraph) shows R.string.app_deleted_change_not_made once and calls [noticeShown], so the screen never just
     * closes with no word (no-silent-tap rule, owner-approved wording 2026-12-30).
     */
    private val _notice = MutableStateFlow(false)
    val notice: StateFlow<Boolean> = _notice.asStateFlow()

    /** The app was found deleted while a change was being sent: mark it and leave the message to show. */
    fun markDeletedDuringChange(projectId: String) { mark(projectId); _notice.value = true }

    fun noticeShown() { _notice.value = false }

    operator fun contains(projectId: String): Boolean = projectId in _ids.value

    /** Test hook. */
    internal fun clear() { _ids.value = emptySet(); _notice.value = false }
}
