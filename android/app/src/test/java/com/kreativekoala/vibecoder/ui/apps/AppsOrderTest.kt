package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.model.Project
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppsOrderTest {
    private fun p(id: String, created: String? = null, updated: String? = null, status: String? = "ready") =
        Project(id = id, title = id, createdAt = created, updatedAt = updated, status = status)

    private fun ids(list: List<Project>) = list.map { it.id }

    @Test fun recentlyEditedComesFirstWhateverTheServerOrder() {
        val old = p("old", created = "2026-01-01T00:00:00Z", updated = "2026-02-01T00:00:00Z")
        val edited = p("edited", created = "2025-06-01T00:00:00Z", updated = "2026-12-01T00:00:00Z")
        assertEquals(listOf("edited", "old"), ids(appsOrder(listOf(old, edited))))
        assertEquals(listOf("edited", "old"), ids(appsOrder(listOf(edited, old))))
    }

    @Test fun nullUpdatedAtFallsBackToCreatedAt() {
        val neverEdited = p("new", created = "2026-12-10T00:00:00Z", updated = null)
        val editedEarlier = p("edited", created = "2026-01-01T00:00:00Z", updated = "2026-11-01T00:00:00Z")
        assertEquals(listOf("new", "edited"), ids(appsOrder(listOf(editedEarlier, neverEdited))))
    }

    @Test fun noDatesGoLastAndKeepServerOrder() {
        val a = p("a")
        val b = p("b", created = "not a date")
        val dated = p("dated", created = "2020-01-01T00:00:00Z")
        assertEquals(listOf("dated", "a", "b"), ids(appsOrder(listOf(a, b, dated))))
    }

    @Test fun buildingStaysOnTop() {
        val building = p("building", created = "2020-01-01T00:00:00Z", status = "building")
        val fresh = p("fresh", updated = "2026-12-18T00:00:00Z")
        assertEquals(listOf("building", "fresh"), ids(appsOrder(listOf(fresh, building))))
    }

    @Test fun comparesInstantsNotStrings() {
        // same instant written two ways, plus microseconds and an offset as Postgres sends them
        val utc = p("utc", updated = "2026-12-18T10:00:00.000001+00:00")
        val ahead = p("ahead", updated = "2026-12-18T11:30:00+02:00") // 09:30 UTC, older
        assertEquals(listOf("utc", "ahead"), ids(appsOrder(listOf(ahead, utc))))
        assertEquals(epochMillis("2026-12-18T10:00:00Z"), epochMillis("2026-12-18T10:00:00"))
        assertNull(epochMillis(""))
    }

    @Test fun lastChangedPrefersUpdatedAt() {
        assertEquals("u", p("x", created = "c", updated = "u").lastChangedAt())
        assertEquals("c", p("x", created = "c").lastChangedAt())
    }
}
