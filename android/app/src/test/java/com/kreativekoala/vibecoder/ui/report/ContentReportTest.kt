package com.kreativekoala.vibecoder.ui.report

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ContentReportTest {
    @Test fun reasonsMatchTheServerList() {
        // backend/routes/reports.routes.js REPORT_REASONS
        assertEquals(listOf("offensive", "sexual", "violent", "illegal", "impersonation", "other"), ContentReport.REASONS.map { it.first })
    }

    @Test fun aBlankNoteIsLeftOutAndALongOneIsCut() {
        val r = ContentReport.request("p1", "other", "   ", ContentReport.SURFACE_BROWSE)
        assertNull(r.note)
        assertEquals("android", r.platform)
        assertEquals("browse", r.surface)
        assertEquals(ContentReport.NOTE_MAX, ContentReport.request("p1", "other", "x".repeat(1500), "preview").note!!.length)
        assertEquals("hate speech", ContentReport.request("p1", "offensive", "  hate speech ", "preview").note)
    }
}
