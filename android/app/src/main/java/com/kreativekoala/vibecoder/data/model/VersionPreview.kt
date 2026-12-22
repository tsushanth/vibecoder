package com.kreativekoala.vibecoder.data.model

/** GET /api/projects/{id}/versions/{sha}/bundle: one older version's files, to look at before restoring it (creator only). */
data class VersionBundleResponse(val success: Boolean = false, val sha: String? = null, val bundle: String? = null)
