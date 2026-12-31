package com.kreativekoala.vibecoder.data.model

import com.kreativekoala.vibecoder.data.remote.SseHttpErrors
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** "HTTP 500: ..." never reaches the Create or change screens: they show their own sentence (owner-approved 2026-12-30). */
class SseErrorRawHttpTest {
    @Test fun aRefusedRequestIsRawHttpButStreamErrorsAndTheLimitAreNot() {
        assertTrue(SseEvent.Error(SseHttpErrors.message(500, """{"error":"Failed to apply tweak"}"""), httpStatus = 500).rawHttp)
        assertTrue(SseEvent.Error(SseHttpErrors.message(403, "nope"), httpStatus = 403).rawHttp)
        assertFalse(SseEvent.Error(SseHttpErrors.message(429, """{"error":"Slow down."}"""), httpStatus = 429).rawHttp)
        assertFalse(SseEvent.Error("Could not apply the change. Please try again.").rawHttp) // a server stream error, already in words
    }

    @Test fun everyScreenThatShowsAStreamErrorChecksRawHttp() {
        val ui = File("src/main/java/com/kreativekoala/vibecoder/ui")
        val create = File(ui, "create/CreateViewModel.kt").readText()
        val detail = File(ui, "apps/ProjectDetailViewModel.kt").readText()
        assertTrue(create.contains("event.rawHttp) appContext.appString(R.string.build_failed_try_again)"))
        assertTrue(create.contains("event.rawHttp) appContext.appString(R.string.change_failed_unchanged)"))
        assertTrue(detail.contains("event.rawHttp) appContext.appString(R.string.change_failed_unchanged)"))
    }
}
