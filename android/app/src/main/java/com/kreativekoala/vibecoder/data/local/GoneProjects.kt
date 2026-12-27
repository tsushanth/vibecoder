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

    operator fun contains(projectId: String): Boolean = projectId in _ids.value

    /** Test hook. */
    internal fun clear() { _ids.value = emptySet() }
}
