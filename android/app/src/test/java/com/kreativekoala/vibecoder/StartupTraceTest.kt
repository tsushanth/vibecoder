package com.kreativekoala.vibecoder

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.atomic.AtomicLong

class StartupTraceTest {
    private val now = AtomicLong(1_000)
    private val trace = StartupTrace(now::get)

    @Test fun finishListsEveryStepSlowestFirst() {
        trace.step("hilt"); now.addAndGet(20)
        trace.step("meta"); now.addAndGet(300)
        trace.step("tiktok"); now.addAndGet(50)
        assertEquals("meta=300,tiktok=50,hilt=20", trace.finish())
    }

    @Test fun stuckStartReportsTheRunningStepOnce() {
        trace.step("hilt"); now.addAndGet(20)
        trace.step("meta"); now.addAndGet(4_000)
        val reports = mutableListOf<Pair<String, Map<String, String>>>()
        trace.watch(limitMs = 1) { step, context -> reports += step to context }.join(5_000)
        assertEquals(listOf("meta" to mapOf("step" to "meta", "step_ms" to "4000", "done_steps" to "hilt=20")), reports)
    }

    @Test fun finishedStartReportsNothing() {
        var reported = false
        trace.step("hilt")
        val watch = trace.watch(limitMs = 60_000) { _, _ -> reported = true }
        trace.finish()
        watch.join(5_000)
        assertFalse("finish must stop the watch", watch.isAlive)
        assertFalse(reported)
    }

    /** Each start in onCreate has its own step, so a slow one is not counted under its neighbour's name. */
    @Test fun everyStartInOnCreateHasItsOwnStep() {
        val body = File("src/main/java/com/kreativekoala/vibecoder/VibeBuildApplication.kt").readText().substringAfter("override fun onCreate()")
        val starts = listOf(
            "super.onCreate()", "FailureReporter.init(", "NotificationHelper.createChannel(", "LifecycleReporter.init(",
            "AppEventsLogger.activateApp(", "FirebaseAnalyticsHelper.initialize(", "TikTokHelper.initialize(", "RatingCounters.init(",
            "RatingKit.init(", "InAppUpdate.init(", "Enjoy.init(", "Notices.init(", "Purchases.configure(", "RegistrationSync(",
        )
        assertTrue("the watch must start before super.onCreate", body.indexOf("trace.watch(") in 0 until body.indexOf("super.onCreate()"))
        var from = 0
        for (start in starts) {
            val at = body.indexOf(start, from)
            assertTrue("$start missing or out of order", at >= 0)
            assertTrue("no step before $start", body.substring(from, at).contains("trace.step(\""))
            from = at
        }
        assertTrue("finish must come last", body.indexOf("trace.finish()") > from)
    }
}
