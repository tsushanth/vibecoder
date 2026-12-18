package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.util.PushOpen
import com.kreativekoala.vibecoder.util.PushTap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NextStepPushTest {
    private val pid = "123e4567-e89b-12d3-a456-426614174000"
    private val t1 = "eyJ2IjoxLCJzIjoib3BlbiJ9.abcdefghijklmnopqrstuvwxyz-_0123456789"
    private val t2 = "eyJ2IjoxLCJzIjoicHJvaiJ9.abcdefghijklmnopqrstuvwxyz-_0123456789"
    private val t3 = "eyJ2IjoxLCJzIjoiYWxsIn0.abcdefghijklmnopqrstuvwxyz-_0123456789"
    private fun data(vararg over: Pair<String, String?>): Map<String, String> {
        val m = mutableMapOf("kind" to "next_step_suggest", "projectId" to pid, "ideas" to "dark_mode,search,chart", "t" to t1, "ts" to t2, "ta" to t3)
        for ((k, v) in over) if (v == null) m.remove(k) else m[k] = v
        return m
    }

    @Test fun a_well_formed_notice_is_read() {
        assertEquals(NextStepNotice(pid, listOf("dark_mode", "search", "chart"), t1, t2, t3), NextStepPush.parse(data()))
    }

    @Test fun a_notice_missing_a_field_or_with_an_odd_one_is_dropped() {
        assertNull(NextStepPush.parse(data("projectId" to null)))
        assertNull(NextStepPush.parse(data("projectId" to "../account")))
        assertNull(NextStepPush.parse(data("t" to null)))
        assertNull(NextStepPush.parse(data("ts" to "short")))
        assertNull(NextStepPush.parse(data("ta" to "not a token ".repeat(5))))
        assertNull(NextStepPush.parse(data("ideas" to "")))
        assertNull(NextStepPush.parse(data("ideas" to "unknown_one,another")))
    }

    @Test fun unknown_ideas_are_dropped_and_the_rest_kept_to_three() {
        val n = NextStepPush.parse(data("ideas" to "bogus, search ,search,dark_mode,chart,share"))!!
        assertEquals(listOf("search", "dark_mode", "chart"), n.ideas)
    }

    @Test fun a_tapped_notice_needs_its_app_and_token() {
        assertEquals(PushTap(pid, "next_step_suggest", t1), PushOpen.parse(pid, "next_step_suggest", t1))
        assertNull(PushOpen.parse(null, "next_step_suggest", t1))
        assertNull(PushOpen.parse(pid, "next_step_suggest", null))
        assertNull(PushOpen.parse(pid, "next_step_suggest", "short"))
        assertNull(PushOpen.parse("../x", "next_step_suggest", t1))
    }

    @Test fun other_kinds_do_not_carry_a_token() {
        assertEquals(PushTap(pid, "build_ready"), PushOpen.parse(pid, "build_ready", t1))
    }
}
