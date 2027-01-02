package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.model.Project

/**
 * An app opened from My Apps while it is still being built has no code yet, so it cannot be previewed or published. That is not a
 * failure: the screen says it is still building (the card's own words) instead of "Couldn't create preview" (29 Dec and 1 Jan, 2.8.17 and
 * 2.8.22: the preview deploy answered 400 "No bundle", the person saw an error, and the rating prompt was held back for two hours).
 * The server answers such a deploy with 409 `not_ready` (vibecoder-api, deploy route) in case the app's copy of the status is old.
 */
object StillBuilding {
    private val BUILDING = setOf("building", "question", "queued")

    /** The app has no preview to show yet: still building and no link of any kind. */
    fun of(project: Project): Boolean =
        project.status in BUILDING && project.publishedUrl == null && project.previewUrl == null && project.bundle.isNullOrBlank()

    /** A deploy answer of 409 whose body names `not_ready`. [body] is the error body, read once by the caller. */
    fun isNotReady(code: Int, body: String?): Boolean = code == 409 && body?.contains("\"not_ready\"") == true
}

/** Thrown by the deploy call when the server says the app is still being built (409 not_ready). */
class StillBuildingException : Exception("not_ready")
