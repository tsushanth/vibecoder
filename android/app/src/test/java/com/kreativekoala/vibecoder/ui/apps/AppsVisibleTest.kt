package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.model.Project
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AppsVisibleTest {
    private fun p(id: String, status: String?) = Project(id = id, title = id, status = status)

    @Test fun dropsFailedAndQuestionKeepsBuildingAndReady() {
        val projects = listOf(p("a", "failed"), p("b", "building"), p("c", "question"), p("d", "ready"))
        assertEquals(listOf("b", "d"), appsVisible(projects).map { it.id })
    }

    @Test fun onlyFailedOrQuestionLeavesNothingSoTheEmptyStateShows() {
        assertTrue(appsVisible(listOf(p("a", "failed"), p("b", "question"))).isEmpty())
    }
}
