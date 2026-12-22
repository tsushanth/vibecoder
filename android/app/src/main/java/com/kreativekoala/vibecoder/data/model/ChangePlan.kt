package com.kreativekoala.vibecoder.data.model

/** POST /api/projects/{id}/change-plan (plan first for a long change; 404 while the server switch is off). */
data class ChangePlanRequest(val userId: String, val tweakDescription: String)

data class ChangePlanResponse(val success: Boolean = false, val plan: ChangePlanDto? = null)

data class ChangePlanDto(val summary: String? = null, val steps: List<String>? = null)
