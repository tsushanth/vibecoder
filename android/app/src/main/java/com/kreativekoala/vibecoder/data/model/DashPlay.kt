package com.kreativekoala.vibecoder.data.model

/** A spreadsheet sent with a dashboard build or "Replace data". [data] is base64 of the file (no data: prefix). */
data class DataFile(val name: String, val data: String)

/** GET api/projects/{id}/dashboard (owner only). Nullable, as Gson ignores Kotlin defaults. */
data class DashboardInfoResponse(
    val success: Boolean? = null,
    val isDashboard: Boolean? = null,
    val title: String? = null,
    val rows: Int? = null,
    val charts: Int? = null
)

/** POST api/projects/{id}/data. */
data class DataReplaceRequest(val dataFile: DataFile)

/** The answer to "Replace data"; the new bundle is read only to refresh a preview already on screen. */
data class DataReplaceResponse(
    val success: Boolean? = null,
    val bundle: String? = null,
    val rows: Int? = null,
    val previewUrl: String? = null
)

/** GET api/projects/{id}/export-aab: the package name to show ([locked] = saved by an earlier download, cannot change). */
data class AabInfoResponse(
    val success: Boolean? = null,
    val packageName: String? = null,
    val locked: Boolean? = null,
    val defaultPackage: String? = null
)

/**
 * POST api/projects/{id}/export-aab. [packageName] only while it can still be chosen; [key] only for an update.
 * The key and its password travel in this one request and are kept nowhere (see PlayExportRepository).
 */
data class AabExportRequest(val packageName: String? = null, val key: AabKey? = null)

data class AabKey(val jks: String, val password: String, val alias: String) {
    /** Never the key or the password, should this object ever reach a log line. */
    override fun toString(): String = "AabKey(alias=$alias)"
}
