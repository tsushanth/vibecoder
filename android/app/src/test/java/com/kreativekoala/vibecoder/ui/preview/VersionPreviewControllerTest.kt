package com.kreativekoala.vibecoder.ui.preview

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import java.io.File

@OptIn(ExperimentalCoroutinesApi::class)
class VersionPreviewControllerTest {
    @Test fun opensShowsAndDiscardsTheFolderOnClose() = runTest {
        val gone = mutableListOf<File>()
        val dir = File("v1")
        val c = VersionPreviewController(TestScope(testScheduler), fetch = { _, _ -> Result.success(dir) }, discard = { gone += it })
        c.open("p", "abc1234", "Version 1")
        assertTrue(c.state.value is VersionPreviewState.Loading)
        advanceUntilIdle()
        assertEquals(VersionPreviewState.Ready("abc1234", "Version 1", dir), c.state.value)
        c.close()
        assertEquals(VersionPreviewState.Closed, c.state.value)
        assertEquals(listOf(dir), gone)
    }

    @Test fun aLateAnswerForAClosedPreviewIsDiscarded() = runTest {
        val gone = mutableListOf<File>()
        val gate = CompletableDeferred<Unit>()
        val c = VersionPreviewController(TestScope(testScheduler), fetch = { _, sha -> gate.await(); Result.success(File(sha)) }, discard = { gone += it })
        c.open("p", "aaaaaaa", "Version 1")
        c.open("p", "bbbbbbb", "Version 2")
        gate.complete(Unit); advanceUntilIdle()
        assertEquals("bbbbbbb", (c.state.value as VersionPreviewState.Ready).sha)
    }

    @Test fun failuresShowTheReason() = runTest {
        val c = VersionPreviewController(TestScope(testScheduler), fetch = { _, _ -> Result.failure(VersionPreviewFailure(VersionPreviewError.SIGN_IN)) })
        c.open("p", "abc1234", "Version 1"); advanceUntilIdle()
        assertEquals(VersionPreviewError.SIGN_IN, (c.state.value as VersionPreviewState.Failed).error)
        assertEquals(VersionPreviewError.NOT_FOUND, versionPreviewError(404))
        assertEquals(VersionPreviewError.UNAVAILABLE, versionPreviewError(503))
    }
}
