package com.kreativekoala.vibecoder.ui.create

/** Whether the Create chat is showing an app that was deleted in this run of the app. */
object DeletedProjectPolicy {
    fun showsDeleted(savedProjectId: String?, buildProjectId: String?, deleted: Set<String>): Boolean =
        (savedProjectId != null && savedProjectId in deleted) || (buildProjectId != null && buildProjectId in deleted)
}
