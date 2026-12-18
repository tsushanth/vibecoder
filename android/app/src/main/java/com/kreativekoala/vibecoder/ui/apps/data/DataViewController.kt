package com.kreativekoala.vibecoder.ui.apps.data

import com.kreativekoala.vibecoder.data.model.DataPageResponse
import com.kreativekoala.vibecoder.data.repository.DataApi
import com.kreativekoala.vibecoder.data.repository.DataFailure
import com.kreativekoala.vibecoder.data.repository.DataResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** PEEKED: the project has tables to show, the section is closed and nothing has been read for display yet. */
enum class DataLoad { IDLE, PEEKED, LOADING, READY, HIDDEN, ERROR }

enum class DataError { UNAUTHORIZED, FORBIDDEN, RATE_LIMITED, TOO_LARGE, NETWORK, OTHER }

enum class DataNote { ROW_DELETED, PERSON_DELETED }

/** One table of the published app: a name, who can read it, and how many rows it has. Rows are only fetched for a [viewable] table. */
data class DataTable(val name: String, val access: String, val rows: Long, val viewable: Boolean, val people: Boolean)

/** One row, already turned into plain text. [id] is null when the server sent none that looks like an id: such a row cannot be deleted. */
data class DataRow(val id: String?, val cells: List<Pair<String, String>>)

data class PendingDelete(val table: String, val rowId: String, val person: Boolean)

data class DataViewState(
    val load: DataLoad = DataLoad.IDLE,
    val target: String = "published",
    val available: List<String> = emptyList(),
    val tables: List<DataTable> = emptyList(),
    val viewing: String? = null,
    val rowsLoading: Boolean = false,
    val rowsError: DataError? = null,
    val page: Int = 0,
    val rows: List<DataRow> = emptyList(),
    val hasMore: Boolean = false,
    val confirming: PendingDelete? = null,
    val busy: Boolean = false,
    val note: DataNote? = null,
    val error: DataError? = null
) {
    // a state is easy to log by accident; keep what other people typed out of it
    override fun toString() = "DataViewState(load=$load, tables=${tables.size}, viewing=$viewing, rows=${rows.size}, busy=$busy, error=$error)"
}

/**
 * Framework-free state machine for the "Collected data" section of a project: read-only, for the app's creator. It lists the tables and
 * their row counts, shows rows (50 to a page) of tables other people can already read, and deletes a row or, for an inbox table, everything
 * one person sent. Inject a fake [DataApi] and a TestScope in unit tests. Everything a person typed is kept as plain text.
 */
class DataViewController(
    private val api: DataApi,
    private val scope: CoroutineScope
) {
    private val _state = MutableStateFlow(DataViewState())
    val state: StateFlow<DataViewState> = _state.asStateFlow()

    private var projectId: String? = null

    /**
     * Does this project have anything to show? Not counted as the section being opened. The card stays out of the way (HIDDEN) unless the
     * server's data view is on, the app is the creator's and it has at least one table; any failure also leaves it hidden.
     */
    fun peek(projectId: String) {
        if (this.projectId == projectId && _state.value.load != DataLoad.IDLE) return
        _state.update { DataViewState() }
        this.projectId = projectId
        scope.launch {
            when (val r = api.overview(projectId, null, peek = true)) {
                is DataResult.Ok -> _state.update {
                    if (r.value.tables.orEmpty().isEmpty()) DataViewState(load = DataLoad.HIDDEN) else it.copy(load = DataLoad.PEEKED)
                }
                is DataResult.Failed -> _state.update { DataViewState(load = DataLoad.HIDDEN) }
            }
        }
    }

    /** The read that happens when the creator opens the section: this is the one the server counts. */
    fun load(projectId: String, force: Boolean = false, target: String? = null, refresh: Boolean = false) {
        if (!force && this.projectId == projectId && _state.value.load.let { it == DataLoad.READY || it == DataLoad.LOADING }) return
        if (this.projectId != projectId) _state.update { DataViewState() }
        this.projectId = projectId
        // a refresh after a delete keeps the note and the table list on screen instead of blanking them
        _state.update { if (refresh) it else it.copy(load = DataLoad.LOADING, error = null, note = null) }
        scope.launch {
            when (val r = api.overview(projectId, target)) {
                is DataResult.Ok -> {
                    val tables = r.value.tables.orEmpty().mapNotNull { t ->
                        val name = t.name?.takeIf { NAME.matches(it) } ?: return@mapNotNull null
                        val access = t.access?.takeIf { it in ACCESS } ?: return@mapNotNull null
                        DataTable(name, access, (t.rows ?: 0L).coerceAtLeast(0L), t.viewable == true, t.people == true)
                    }
                    val shown = (target ?: r.value.target)?.takeIf { it in TARGETS } ?: "published"
                    val available = r.value.available.orEmpty().filter { it in TARGETS }
                    _state.update {
                        it.copy(load = DataLoad.READY, target = shown, available = available, tables = tables, error = null,
                            viewing = it.viewing?.takeIf { v -> tables.any { t -> t.name == v && t.viewable } })
                    }
                }
                is DataResult.Failed -> _state.update {
                    when (r.failure) {
                        // the view is off for this app, or it is not the creator's: nothing to show either way
                        DataFailure.Unavailable, DataFailure.Forbidden -> DataViewState(load = DataLoad.HIDDEN)
                        else -> it.copy(load = DataLoad.ERROR, error = r.failure.toError())
                    }
                }
            }
        }
    }

    fun retry() { projectId?.let { load(it, force = true, target = _state.value.target) } }

    fun switchTarget(target: String) {
        val id = projectId ?: return
        if (target !in TARGETS || target == _state.value.target) return
        _state.update { it.copy(viewing = null, rows = emptyList(), page = 0, hasMore = false, rowsError = null, confirming = null) }
        load(id, force = true, target = target)
    }

    fun viewTable(name: String) {
        val t = _state.value.tables.firstOrNull { it.name == name && it.viewable } ?: return
        _state.update { it.copy(viewing = t.name, page = 0, rows = emptyList(), hasMore = false, rowsError = null, note = null, confirming = null) }
        loadRows(t.name, 0)
    }

    fun closeTable() = _state.update { it.copy(viewing = null, rows = emptyList(), page = 0, hasMore = false, rowsError = null, confirming = null) }

    fun nextPage() { val s = _state.value; val v = s.viewing ?: return; if (s.hasMore && !s.rowsLoading) loadRows(v, s.page + 1) }

    fun previousPage() { val s = _state.value; val v = s.viewing ?: return; if (s.page > 0 && !s.rowsLoading) loadRows(v, s.page - 1) }

    fun retryRows() { val s = _state.value; s.viewing?.let { loadRows(it, s.page) } }

    private fun loadRows(table: String, page: Int) {
        val id = projectId ?: return
        val target = _state.value.target
        _state.update { it.copy(rowsLoading = true, rowsError = null) }
        scope.launch {
            when (val r = api.page(id, table, page, target)) {
                is DataResult.Ok -> _state.update { s ->
                    // an answer for a table the creator has since closed or changed is dropped
                    if (s.viewing != table) s else s.copy(rowsLoading = false, page = page, rows = rowsOf(r.value), hasMore = r.value.hasMore == true)
                }
                is DataResult.Failed -> _state.update { if (it.viewing != table) it else it.copy(rowsLoading = false, rowsError = r.failure.toError()) }
            }
        }
    }

    /** Asks for a confirmation first. [person]: remove everything the person behind this row sent, not just the row. */
    fun askDelete(rowId: String, person: Boolean) {
        val s = _state.value
        val table = s.viewing ?: return
        if (s.busy || !UUID.matches(rowId)) return
        if (person && s.tables.none { it.name == table && it.people }) return
        _state.update { it.copy(confirming = PendingDelete(table, rowId, person), note = null, error = null) }
    }

    fun cancelDelete() = _state.update { it.copy(confirming = null) }

    fun confirmDelete() {
        val id = projectId ?: return
        val s = _state.value
        val p = s.confirming ?: return
        if (s.busy) return
        _state.update { it.copy(busy = true, error = null, note = null) }
        scope.launch {
            val r = if (p.person) api.deletePerson(id, p.table, p.rowId, s.target) else api.deleteRow(id, p.table, p.rowId, s.target)
            when (r) {
                is DataResult.Ok -> {
                    _state.update { it.copy(busy = false, confirming = null, note = if (p.person) DataNote.PERSON_DELETED else DataNote.ROW_DELETED) }
                    // counts and rows are read again: a person's data may have been in several tables
                    val cur = _state.value
                    load(id, force = true, target = cur.target, refresh = true)
                    cur.viewing?.let { loadRows(it, cur.page) }
                }
                is DataResult.Failed -> _state.update { it.copy(busy = false, confirming = null, error = r.failure.toError()) }
            }
        }
    }

    private fun rowsOf(page: DataPageResponse): List<DataRow> {
        val columns = page.columns.orEmpty().mapNotNull { c -> c.name?.takeIf { NAME.matches(it) } }.filter { it != "id" }
        return page.rows.orEmpty().map { row ->
            val rowId = (row["id"] as? String)?.takeIf { UUID.matches(it) }
            DataRow(rowId, columns.map { it to cellText(row[it]) })
        }
    }

    private fun DataFailure.toError() = when (this) {
        DataFailure.Unauthorized -> DataError.UNAUTHORIZED
        DataFailure.Forbidden -> DataError.FORBIDDEN
        DataFailure.RateLimited -> DataError.RATE_LIMITED
        DataFailure.TooLarge -> DataError.TOO_LARGE
        DataFailure.Network -> DataError.NETWORK
        DataFailure.Unavailable, DataFailure.Other -> DataError.OTHER
    }

    companion object {
        const val MAX_CELL = 500
        private val NAME = Regex("^[a-z][a-z0-9_]{0,40}$")
        private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
        private val ACCESS = setOf("owner", "public_read", "authenticated", "private", "inbox")
        private val TARGETS = setOf("published", "preview")

        /** The text to draw for a cell: always a plain string (never markup or a link), cut to [MAX_CELL] characters. */
        fun cellText(value: Any?): String {
            val text = when (value) {
                null -> ""
                is String -> value
                is Boolean -> value.toString()
                is Number -> {
                    val d = value.toDouble()
                    if (d == Math.floor(d) && !d.isInfinite() && Math.abs(d) < 1e15) d.toLong().toString() else value.toString()
                }
                else -> value.toString()
            }
            return if (text.length > MAX_CELL) text.take(MAX_CELL) + "…" else text
        }
    }
}
