package com.kreativekoala.vibecoder.data.model

/** GET/PUT /api/projects/{id}/knowledge: the maker's standing instructions for one app (creator only; 404 while the server switch is off). */
data class KnowledgeResponse(val success: Boolean = false, val knowledge: String? = null, val code: String? = null)

data class KnowledgeRequest(val userId: String, val knowledge: String)
