package com.kreativekoala.vibecoder.data.model

/** What a published app collected, as the server returns it. Every field nullable, as Gson ignores Kotlin defaults. */
data class DataColumn(val name: String? = null, val type: String? = null)

data class DataTableInfo(
    val name: String? = null,
    val access: String? = null,
    val rows: Long? = null,
    val viewable: Boolean? = null,
    val people: Boolean? = null,
    val columns: List<DataColumn>? = null
)

data class DataOverviewResponse(
    val target: String? = null,
    val available: List<String>? = null,
    val tables: List<DataTableInfo>? = null
)

data class DataPageResponse(
    val page: Int? = null,
    val columns: List<DataColumn>? = null,
    val rows: List<Map<String, Any?>>? = null,
    val hasMore: Boolean? = null
)
