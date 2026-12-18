package com.kreativekoala.vibecoder.util

import com.kreativekoala.vibecoder.util.BuildStages.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BuildStagesTest {
    private fun view(stage: String, repaired: Boolean = false, outcome: Outcome = Outcome.Building) =
        BuildStages.steps(stage, repaired, outcome).joinToString(" ") { "${it.first.name.lowercase()}:${it.second.name.lowercase()}" }

    @Test fun onlyRealStagesAreRead() {
        for (s in listOf("queued", "generating", "checking", "repairing")) assertEquals(s, BuildStages.read(s))
        for (s in listOf(null, "", "polish", "verify", "generate", "something")) assertEquals(BuildStages.WORKING, BuildStages.read(s))
    }

    @Test fun noKnownStageShowsNoSteps() {
        for (o in Outcome.values()) assertTrue(BuildStages.steps("working", false, o).isEmpty())
        assertTrue(BuildStages.steps("polish", false, Outcome.Building).isEmpty())
    }

    @Test fun stepsFollowTheStageAndRepairAppearsOnlyAfterARepair() {
        assertEquals("queued:active generating:todo checking:todo done:todo", view("queued"))
        assertEquals("queued:done generating:active checking:todo done:todo", view("generating"))
        assertEquals("queued:done generating:done checking:active done:todo", view("checking"))
        assertEquals("queued:done generating:done checking:done repairing:active done:todo", view("repairing", repaired = true))
        assertEquals("queued:done generating:done checking:done repairing:active done:todo", view("checking", repaired = true))
    }

    @Test fun readyAndFailed() {
        assertEquals("queued:done generating:done checking:done done:done", view("checking", outcome = Outcome.Ready))
        assertEquals("queued:done generating:done done:done", view("generating", outcome = Outcome.Ready))
        assertEquals("queued:done generating:done checking:stopped done:todo", view("checking", outcome = Outcome.Failed))
    }
}
