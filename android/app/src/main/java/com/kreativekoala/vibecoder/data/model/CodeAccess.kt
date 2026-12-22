package com.kreativekoala.vibecoder.data.model

/** GET /api/projects/{id}/code: the current files of a project, for its creator. Text files carry their content. */
data class CodeListingResponse(
    val files: List<CodeFileDto>? = null,
    val omitted: Int? = null,
    val totalBytes: Long? = null,
    val skippedCount: Int? = null
)

data class CodeFileDto(
    val path: String? = null,
    val size: Long? = null,
    val text: Boolean? = null,
    val language: String? = null,
    val content: String? = null,
    val tooLarge: Boolean? = null
)
