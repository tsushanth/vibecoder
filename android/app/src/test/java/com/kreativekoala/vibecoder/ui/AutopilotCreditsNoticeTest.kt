package com.kreativekoala.vibecoder.ui

import com.kreativekoala.vibecoder.data.model.AutopilotAccountCredits
import com.kreativekoala.vibecoder.ui.main.AutopilotCreditsNotice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AutopilotCreditsNoticeTest {
    private val live = AutopilotAccountCredits(plan = "free", left = 20, grant = 20, resetsAt = "2027-01-01T00:00:00.000Z", freeGrant = 20, proGrant = 250)

    @Test fun showsOnceTheServerReportsCredits() {
        assertEquals(AutopilotCreditsNotice.Content(free = 20, pro = 250, left = 20, resetsAt = "2027-01-01T00:00:00.000Z"), AutopilotCreditsNotice.content(false, live))
    }

    @Test fun neverWhileTheGateIsOffOrAfterItWasSeen() {
        assertNull(AutopilotCreditsNotice.content(false, null))
        assertNull(AutopilotCreditsNotice.content(true, live))
    }

    @Test fun incompleteAnswersShowNothing() {
        assertNull(AutopilotCreditsNotice.content(false, live.copy(left = null)))
        assertNull(AutopilotCreditsNotice.content(false, live.copy(resetsAt = "soon")))
        assertNull(AutopilotCreditsNotice.content(false, live.copy(freeGrant = 0)))
        assertNull(AutopilotCreditsNotice.content(false, live.copy(proGrant = null)))
    }
}
