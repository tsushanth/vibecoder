package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.model.AutoChoice
import com.kreativekoala.vibecoder.data.model.Project
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AfterChoicePickedTest {
    private val offered = Project(id = "a", title = "A", status = "ready", autoChoice = AutoChoice(question = "Q", round = 1))
    private val other = Project(id = "b", title = "B", status = "ready", autoChoice = AutoChoice(question = "Q2", round = 1))

    @Test fun pickedCardDropsTheNoticeAndShowsBuilding() {
        val out = afterChoicePicked(listOf(offered, other), "a")
        assertEquals("building", out[0].status)
        assertNull(out[0].autoChoice)
        assertEquals(other, out[1])
    }

    @Test fun aFreshReadThatMovedOnIsKept() {
        val rebuilt = Project(id = "a", title = "A", status = "ready")
        assertEquals(listOf(rebuilt), afterChoicePicked(listOf(rebuilt), "a", onlyIfStillOffered = true))
    }

    @Test fun aStaleReadStillOfferingIsCorrected() {
        val out = afterChoicePicked(listOf(offered), "a", onlyIfStillOffered = true)
        assertEquals("building", out[0].status)
        assertNull(out[0].autoChoice)
    }
}
