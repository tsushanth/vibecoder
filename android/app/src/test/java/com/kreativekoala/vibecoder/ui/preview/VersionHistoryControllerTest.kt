package com.kreativekoala.vibecoder.ui.preview

import com.kreativekoala.vibecoder.data.model.AppVersion
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VersionHistoryControllerTest {
    private val v1 = AppVersion(sha = "a1")
    private val v2 = AppVersion(sha = "b2")

    @Test fun opensWithTheListAndRestoresAVersion() = runTest {
        var list = listOf(v2, v1)
        val restored = mutableListOf<Pair<String, Int>>()
        val c = VersionHistoryController(TestScope(testScheduler), fetch = { list }, revert = { _, sha -> list = listOf(AppVersion("c3"), v2, v1); "zip-$sha" },
            onRestored = { b, n -> restored += b to n })
        c.open("p")
        assertTrue(c.state.value.open && c.state.value.isLoading)
        advanceUntilIdle()
        assertEquals(listOf(v2, v1), c.state.value.versions)
        c.use("p", "a1"); advanceUntilIdle()
        assertEquals(listOf("zip-a1" to 3), restored)
        assertFalse(c.state.value.open)
        assertFalse(c.state.value.isReverting)
    }

    @Test fun noProjectNoSheet() = runTest {
        val c = VersionHistoryController(TestScope(testScheduler), fetch = { error("not called") }, revert = { _, _ -> null }, onRestored = { _, _ -> })
        c.open(null); advanceUntilIdle()
        assertFalse(c.state.value.open)
    }

    @Test fun failuresAreReportedAndTheSheetStays() = runTest {
        val c = VersionHistoryController(TestScope(testScheduler), fetch = { throw RuntimeException("offline") }, revert = { _, _ -> null }, onRestored = { _, _ -> fail() })
        c.open("p"); advanceUntilIdle()
        assertEquals(VersionHistoryState.Failure.LOAD, c.state.value.failure)
        c.failureShown()
        c.use("p", "a1"); advanceUntilIdle()
        assertEquals(VersionHistoryState.Failure.RESTORE, c.state.value.failure)
        assertTrue(c.state.value.open)
    }
}
