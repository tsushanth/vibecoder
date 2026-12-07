package com.kreativekoala.vibecoder.ui.apps.data

import com.kreativekoala.vibecoder.data.model.DataColumn
import com.kreativekoala.vibecoder.data.model.DataOverviewResponse
import com.kreativekoala.vibecoder.data.model.DataPageResponse
import com.kreativekoala.vibecoder.data.model.DataTableInfo
import com.kreativekoala.vibecoder.data.repository.DataApi
import com.kreativekoala.vibecoder.data.repository.DataFailure
import com.kreativekoala.vibecoder.data.repository.DataRepository
import com.kreativekoala.vibecoder.data.repository.DataResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DataViewControllerTest {
    private val ROW1 = "11111111-1111-4111-8111-111111111111"
    private val ROW2 = "22222222-2222-4222-8222-222222222222"

    private class FakeApi : DataApi {
        var overview: DataResult<DataOverviewResponse> = DataResult.Ok(DataOverviewResponse())
        var page: DataResult<DataPageResponse> = DataResult.Ok(DataPageResponse())
        var delete: DataResult<Unit> = DataResult.Ok(Unit)
        val overviewCalls = mutableListOf<Pair<String?, Boolean>>()
        val pageCalls = mutableListOf<Triple<String, Int, String?>>()
        val deletes = mutableListOf<String>()
        override suspend fun overview(projectId: String, app: String?, peek: Boolean): DataResult<DataOverviewResponse> { overviewCalls += app to peek; return overview }
        override suspend fun page(projectId: String, table: String, page: Int, app: String?): DataResult<DataPageResponse> { pageCalls += Triple(table, page, app); return this.page }
        override suspend fun deleteRow(projectId: String, table: String, rowId: String, app: String?): DataResult<Unit> { deletes += "row:$table:$rowId:$app"; return delete }
        override suspend fun deletePerson(projectId: String, table: String, rowId: String, app: String?): DataResult<Unit> { deletes += "person:$table:$rowId:$app"; return delete }
    }

    private fun table(name: String, access: String, rows: Long, viewable: Boolean, people: Boolean = false) =
        DataTableInfo(name, access, rows, viewable, people, listOf(DataColumn("text", "text")))

    private fun overview(vararg t: DataTableInfo, available: List<String> = listOf("published", "preview")) =
        DataResult.Ok(DataOverviewResponse("published", available, t.toList()))

    private fun page(rows: List<Map<String, Any?>>, hasMore: Boolean = false) =
        DataResult.Ok(DataPageResponse(0, listOf(DataColumn("id", "uuid"), DataColumn("text", "text"), DataColumn("submitter", "text")), rows, hasMore))

    private fun TestScope.opened(api: FakeApi): DataViewController {
        val c = DataViewController(api, this)
        c.load("proj-1"); advanceUntilIdle()
        return c
    }

    @Test fun peek_showsTheCardOnlyWhenThereAreTables_andIsNotTheOpenedRead() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 3, true))
        val c = DataViewController(api, this); c.peek("proj-1"); advanceUntilIdle()
        assertEquals(DataLoad.PEEKED, c.state.value.load)
        assertEquals(listOf<Pair<String?, Boolean>>(null to true), api.overviewCalls)
        val none = FakeApi(); none.overview = overview()
        val d = DataViewController(none, this); d.peek("proj-1"); advanceUntilIdle()
        assertEquals(DataLoad.HIDDEN, d.state.value.load)
    }

    @Test fun peek_anyFailureLeavesTheCardHidden() = runTest {
        for (f in listOf(DataFailure.Unavailable, DataFailure.Forbidden, DataFailure.Unauthorized, DataFailure.Network, DataFailure.Other)) {
            val api = FakeApi(); api.overview = DataResult.Failed(f)
            val c = DataViewController(api, this); c.peek("proj-1"); advanceUntilIdle()
            assertEquals(DataLoad.HIDDEN, c.state.value.load)
        }
    }

    @Test fun load_keepsOnlyWellFormedTables_andFlagsWhichRowsMayBeShown() = runTest {
        val api = FakeApi()
        api.overview = overview(
            table("posts", "public_read", 3, true), table("diary", "owner", 9, false), table("Bad Name", "owner", 1, true),
            table("odd", "admin", 1, true), table("orders", "inbox", -4, true, people = true)
        )
        val c = opened(api)
        assertEquals(DataLoad.READY, c.state.value.load)
        assertEquals(listOf("posts", "diary", "orders"), c.state.value.tables.map { it.name })
        assertEquals(listOf(true, false, true), c.state.value.tables.map { it.viewable })
        assertEquals(0L, c.state.value.tables[2].rows)
        assertEquals(listOf(null to false), api.overviewCalls)
    }

    @Test fun load_failures_hideWhenUnavailableOrNotTheCreator_elseShowAnError() = runTest {
        val a = FakeApi(); a.overview = DataResult.Failed(DataFailure.Unavailable)
        assertEquals(DataLoad.HIDDEN, opened(a).state.value.load)
        val b = FakeApi(); b.overview = DataResult.Failed(DataFailure.Forbidden)
        assertEquals(DataLoad.HIDDEN, opened(b).state.value.load)
        val n = FakeApi(); n.overview = DataResult.Failed(DataFailure.Network)
        val c = opened(n)
        assertEquals(DataLoad.ERROR, c.state.value.load); assertEquals(DataError.NETWORK, c.state.value.error)
        n.overview = overview(table("posts", "public_read", 1, true)); c.retry(); advanceUntilIdle()
        assertEquals(DataLoad.READY, c.state.value.load); assertNull(c.state.value.error)
    }

    @Test fun rows_areOnlyFetchedForViewableTables_andEveryCellIsPlainText() = runTest {
        val api = FakeApi()
        api.overview = overview(table("posts", "public_read", 2, true), table("diary", "owner", 5, false))
        api.page = page(listOf(
            mapOf("id" to ROW1, "text" to "<img src=x onerror=alert(1)>", "submitter" to null),
            mapOf("id" to "not-an-id", "text" to 3.0, "submitter" to true)
        ), hasMore = true)
        val c = opened(api)
        c.viewTable("diary"); advanceUntilIdle()
        assertTrue(api.pageCalls.isEmpty()); assertNull(c.state.value.viewing)
        c.viewTable("posts"); advanceUntilIdle()
        val rows = c.state.value.rows
        assertEquals(listOf("text" to "<img src=x onerror=alert(1)>", "submitter" to ""), rows[0].cells)
        assertEquals(ROW1, rows[0].id); assertNull(rows[1].id)
        assertEquals(listOf("text" to "3", "submitter" to "true"), rows[1].cells)
        assertTrue(c.state.value.hasMore)
        assertEquals(listOf(Triple("posts", 0, "published")), api.pageCalls)
    }

    @Test fun cellText_isCutAndNeverMarkup() {
        assertEquals(500 + 1, DataViewController.cellText("x".repeat(900)).length)
        assertEquals("", DataViewController.cellText(null))
        assertEquals("2.5", DataViewController.cellText(2.5))
        assertEquals("7", DataViewController.cellText(7.0))
        assertEquals("[a, b]", DataViewController.cellText(listOf("a", "b")))
    }

    @Test fun paging_movesOneStepAtATime_andOnlyWhereThereIsAnotherPage() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 80, true))
        api.page = page(listOf(mapOf("id" to ROW1, "text" to "a")), hasMore = true)
        val c = opened(api); c.viewTable("posts"); advanceUntilIdle()
        c.previousPage(); advanceUntilIdle()
        assertEquals(1, api.pageCalls.size)
        c.nextPage(); advanceUntilIdle()
        assertEquals(1, c.state.value.page)
        api.page = page(listOf(mapOf("id" to ROW2, "text" to "b")), hasMore = false)
        c.nextPage(); advanceUntilIdle()
        assertEquals(2, c.state.value.page)
        c.nextPage(); advanceUntilIdle()
        assertEquals(listOf(0, 1, 2), api.pageCalls.map { it.second })
    }

    @Test fun deleting_asksFirst_thenDeletes_andReadsTheCountsAgain() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 2, true))
        api.page = page(listOf(mapOf("id" to ROW1, "text" to "a"), mapOf("id" to ROW2, "text" to "b")))
        val c = opened(api); c.viewTable("posts"); advanceUntilIdle()
        c.askDelete(ROW1, person = false)
        assertEquals(PendingDelete("posts", ROW1, false), c.state.value.confirming)
        assertTrue(api.deletes.isEmpty())
        c.cancelDelete(); assertNull(c.state.value.confirming)
        c.askDelete(ROW1, person = false); api.overview = overview(table("posts", "public_read", 1, true)); api.page = page(listOf(mapOf("id" to ROW2, "text" to "b")))
        c.confirmDelete(); advanceUntilIdle()
        assertEquals(listOf("row:posts:$ROW1:published"), api.deletes)
        assertEquals(DataNote.ROW_DELETED, c.state.value.note)
        assertEquals(1L, c.state.value.tables[0].rows); assertEquals(1, c.state.value.rows.size)
    }

    @Test fun deletingAPerson_isOnlyForTablesThatHavePeople_andNeverForAnIdThatIsNotAnId() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 1, true), table("orders", "inbox", 1, true, people = true))
        api.page = page(listOf(mapOf("id" to ROW1, "text" to "a")))
        val c = opened(api); c.viewTable("posts"); advanceUntilIdle()
        c.askDelete(ROW1, person = true); assertNull(c.state.value.confirming)
        c.askDelete("../../x", person = false); assertNull(c.state.value.confirming)
        c.viewTable("orders"); advanceUntilIdle()
        c.askDelete(ROW1, person = true); c.confirmDelete(); advanceUntilIdle()
        assertEquals(listOf("person:orders:$ROW1:published"), api.deletes)
        assertEquals(DataNote.PERSON_DELETED, c.state.value.note)
    }

    @Test fun aFailedDelete_showsAnError_andChangesNothing() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 1, true))
        api.page = page(listOf(mapOf("id" to ROW1, "text" to "a")))
        val c = opened(api); c.viewTable("posts"); advanceUntilIdle()
        api.delete = DataResult.Failed(DataFailure.RateLimited)
        c.askDelete(ROW1, false); c.confirmDelete(); advanceUntilIdle()
        assertEquals(DataError.RATE_LIMITED, c.state.value.error); assertNull(c.state.value.note); assertFalse(c.state.value.busy)
        assertEquals(1, c.state.value.rows.size)
    }

    @Test fun switchingToThePreview_readsThePreviewsDataAndClosesTheOpenTable() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 1, true))
        api.page = page(listOf(mapOf("id" to ROW1, "text" to "a")))
        val c = opened(api); c.viewTable("posts"); advanceUntilIdle()
        c.switchTarget("preview"); advanceUntilIdle()
        assertEquals("preview", c.state.value.target); assertNull(c.state.value.viewing)
        assertEquals("preview", api.overviewCalls.last().first)
        c.switchTarget("elsewhere"); advanceUntilIdle()
        assertEquals("preview", c.state.value.target)
    }

    @Test fun httpStatusesMapToWhatTheScreenNeeds() {
        assertEquals(DataFailure.Unauthorized, DataRepository.mapHttp(401))
        assertEquals(DataFailure.Forbidden, DataRepository.mapHttp(403))
        assertEquals(DataFailure.Unavailable, DataRepository.mapHttp(404))
        assertEquals(DataFailure.Unavailable, DataRepository.mapHttp(503))
        assertEquals(DataFailure.TooLarge, DataRepository.mapHttp(413))
        assertEquals(DataFailure.RateLimited, DataRepository.mapHttp(429))
        assertEquals(DataFailure.Other, DataRepository.mapHttp(502))
    }

    @Test fun theStateNeverPrintsWhatPeopleTyped() = runTest {
        val api = FakeApi(); api.overview = overview(table("posts", "public_read", 1, true))
        api.page = page(listOf(mapOf("id" to ROW1, "text" to "secret-entry-text")))
        val c = opened(api); c.viewTable("posts"); advanceUntilIdle()
        assertFalse(c.state.value.toString().contains("secret-entry-text"))
    }
}
