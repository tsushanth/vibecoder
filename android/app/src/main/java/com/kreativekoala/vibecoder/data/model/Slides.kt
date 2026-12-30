package com.kreativekoala.vibecoder.data.model

/**
 * GET api/projects/modes (public): which build modes the server offers. Both are off until the server switches them on; a missing
 * field, a 404 or any error reads as off (see [com.kreativekoala.vibecoder.data.repository.BuildModes]). Nullable, as Gson ignores
 * Kotlin defaults.
 */
data class ModesResponse(
    val slides: Boolean? = null,
    val sourceDoc: Boolean? = null,
    val quickEdit: Boolean? = null,
    /** Dashboard from a spreadsheet (DATA_DASH_ENABLED). */
    val dataDash: Boolean? = null,
    /** Download for Google Play (AAB_EXPORT_ENABLED). */
    val aabExport: Boolean? = null
)

/** "Attach a document": the picked file sent with POST api/projects/generate. [data] is base64 of the file (no data: prefix). */
data class SourceDoc(val name: String, val data: String)

/** GET api/projects/{id}/slides: whether this project is a slide deck, how many slides and its title. */
data class SlidesInfoResponse(
    val success: Boolean? = null,
    val isDeck: Boolean? = null,
    val slides: Int? = null,
    val title: String? = null
)
