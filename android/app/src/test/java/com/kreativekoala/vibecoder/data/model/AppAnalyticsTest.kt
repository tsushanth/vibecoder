package com.kreativekoala.vibecoder.data.model

import com.kreativekoala.vibecoder.di.AppModule
import com.kreativekoala.vibecoder.ui.apps.visitors.VisitorsState
import com.kreativekoala.vibecoder.ui.apps.visitors.VisitorsViewModel
import org.junit.Assert.*
import org.junit.Test

class AppAnalyticsTest {
    private val gson = AppModule.provideGson()

    @Test fun parses_totals_and_clean_events() {
        val json = """{"success":true,"days":7,"since":"2026-12-12","totals":{"pageviews":12,"visitors":5,"returning":2,"signups":1},
            "series":{"visitors":[{"day":"2026-12-16","value":3}]},
            "events":[{"name":"signup_click","count":4},{"name":"Bad Name","count":9},{"name":"share","count":2},{"name":"a","count":1},{"name":"b","count":1}]}"""
        val r = gson.fromJson(json, AppAnalyticsResponse::class.java)
        assertTrue(r.isComplete)
        assertEquals(5, r.totals!!.visitors)
        assertEquals(listOf("signup_click", "share", "a"), r.topEvents().map { it.name })
    }

    @Test fun missing_total_is_not_shown_as_zero() {
        val r = gson.fromJson("""{"totals":{"pageviews":1,"visitors":1,"returning":1}}""", AppAnalyticsResponse::class.java)
        assertFalse(r.isComplete)
        assertFalse(gson.fromJson("{}", AppAnalyticsResponse::class.java).isComplete)
    }

    @Test fun not_found_and_signed_out_hide_the_card_other_errors_show_retry() {
        assertEquals(VisitorsState.Hidden, VisitorsViewModel.stateFor(404))
        assertEquals(VisitorsState.Hidden, VisitorsViewModel.stateFor(401))
        assertEquals(VisitorsState.Error, VisitorsViewModel.stateFor(503))
    }

    @Test fun apk_block_is_read_when_complete_and_dropped_otherwise() {
        val ok = gson.fromJson("""{"totals":{"pageviews":1,"visitors":1,"returning":0,"signups":0},"apk":{"totals":{"installs":3,"active":4,"opens":9,"downloads":2}}}""", AppAnalyticsResponse::class.java)
        assertEquals(AppApkTotals(3, 4, 9, 2), ok.apkTotals)
        val none = gson.fromJson("""{"totals":{"pageviews":1,"visitors":1,"returning":0,"signups":0}}""", AppAnalyticsResponse::class.java)
        assertNull(none.apkTotals)
        assertTrue(none.isComplete)
        val broken = gson.fromJson("""{"totals":{"pageviews":1,"visitors":1,"returning":0,"signups":0},"apk":{"totals":{"installs":3,"opens":9,"downloads":2}}}""", AppAnalyticsResponse::class.java)
        assertNull(broken.apkTotals)
    }
}
