package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.model.Project
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneOffset

/** When the app was last changed: updatedAt, else createdAt. */
internal fun Project.lastChangedAt(): String? = updatedAt ?: createdAt

/**
 * My apps order: building projects first, then newest change first (updatedAt, else createdAt).
 * Dates are compared as parsed ISO-8601 instants, not strings; a project without a usable date goes last.
 * The sort is stable, so ties keep the server's order.
 */
internal fun appsOrder(projects: List<Project>): List<Project> =
    projects.sortedWith(
        compareBy<Project> { it.status != "building" }
            .thenByDescending { epochMillis(it.updatedAt) ?: epochMillis(it.createdAt) ?: Long.MIN_VALUE }
    )

internal fun epochMillis(iso: String?): Long? {
    if (iso.isNullOrBlank()) return null
    return try {
        OffsetDateTime.parse(iso).toInstant().toEpochMilli()
    } catch (_: Exception) {
        try {
            LocalDateTime.parse(iso).toInstant(ZoneOffset.UTC).toEpochMilli() // no offset: server times are UTC
        } catch (_: Exception) {
            null
        }
    }
}
