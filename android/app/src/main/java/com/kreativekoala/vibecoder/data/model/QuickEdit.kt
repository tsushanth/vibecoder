package com.kreativekoala.vibecoder.data.model

/** POST api/projects/{id}/quick-edit: the picked element (tag + on-screen text) and what to set. Null fields are left out. */
data class QuickEditRequest(val element: QuickEditElement, val set: QuickEditSet)

data class QuickEditElement(val tag: String, val text: String)

/** [color] and [background] are "#rrggbb"; [fontSize] is 8-96 (px). */
data class QuickEditSet(val text: String? = null, val color: String? = null, val background: String? = null, val fontSize: Int? = null)

/** 200 {success, commitSha, bundle, previewUrl} or {success, unchanged:true}; errors carry {code}. */
data class QuickEditResponse(
    val success: Boolean? = null,
    val commitSha: String? = null,
    val bundle: String? = null,
    val previewUrl: String? = null,
    val unchanged: Boolean? = null,
    val code: String? = null
)
