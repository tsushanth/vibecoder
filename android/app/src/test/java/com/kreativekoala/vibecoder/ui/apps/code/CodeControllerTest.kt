package com.kreativekoala.vibecoder.ui.apps.code

import com.kreativekoala.vibecoder.data.repository.CodeApi
import com.kreativekoala.vibecoder.data.repository.CodeFailure
import com.kreativekoala.vibecoder.data.repository.CodeFile
import com.kreativekoala.vibecoder.data.repository.CodeListing
import com.kreativekoala.vibecoder.data.repository.CodeRepository
import com.kreativekoala.vibecoder.data.repository.CodeResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.OutputStream

@OptIn(ExperimentalCoroutinesApi::class)
class CodeControllerTest {
    private class FakeApi : CodeApi {
        var listResult: CodeResult<CodeListing> = CodeResult.Ok(CodeListing(listOf(
            CodeFile("logo.png", 10, null, false), CodeFile("index.html", 20, "<h1>Hi</h1>", false)), 0))
        var downloadResult: CodeResult<Long> = CodeResult.Ok(3)
        var listCalls = 0
        override suspend fun list(projectId: String): CodeResult<CodeListing> { listCalls++; return listResult }
        override suspend fun download(projectId: String, out: OutputStream): CodeResult<Long> { out.write(byteArrayOf(1, 2, 3)); return downloadResult }
    }

    @Test fun openingLoadsOnceAndSelectsTheFirstTextFile() = runTest {
        val api = FakeApi(); val c = CodeController(api, TestScope(testScheduler)); c.bind("p1")
        c.openViewer(); advanceUntilIdle()
        assertEquals("index.html", c.state.value.selected)
        c.closeViewer(); c.openViewer(); advanceUntilIdle()
        assertEquals(1, api.listCalls)
    }

    @Test fun notOfferedHidesTheCard() = runTest {
        val api = FakeApi().apply { listResult = CodeResult.Failed(CodeFailure.HIDDEN) }
        val c = CodeController(api, TestScope(testScheduler)); c.bind("p1")
        c.openViewer(); advanceUntilIdle()
        assertFalse(c.state.value.visible); assertFalse(c.state.value.open)
    }

    @Test fun otherFailuresShowAnErrorAndRetryWorks() = runTest {
        val api = FakeApi().apply { listResult = CodeResult.Failed(CodeFailure.BUSY) }
        val c = CodeController(api, TestScope(testScheduler)); c.bind("p1")
        c.openViewer(); advanceUntilIdle()
        assertEquals(CodeFailure.BUSY, c.state.value.error); assertTrue(c.state.value.visible)
        api.listResult = CodeResult.Ok(CodeListing(emptyList(), 2)); c.load(); advanceUntilIdle()
        assertNull(c.state.value.error); assertEquals(2, c.state.value.listing?.skippedCount)
    }

    @Test fun downloadWritesIntoThePickedFile() = runTest {
        val api = FakeApi(); val c = CodeController(api, TestScope(testScheduler)); c.bind("p1")
        val out = ByteArrayOutputStream()
        c.download("p1") { out }; advanceUntilIdle()
        assertEquals(true, c.state.value.downloaded); assertArrayEquals(byteArrayOf(1, 2, 3), out.toByteArray())
        c.download("p1") { null }; advanceUntilIdle()
        assertEquals(false, c.state.value.downloaded)
    }

    @Test fun aSaveThatArrivesBeforeTheScreenBindsStillWritesTheZip() = runTest {
        // Android closed the app behind the file picker: the picked file comes back to a fresh controller nobody has bound yet.
        val api = FakeApi(); val c = CodeController(api, TestScope(testScheduler))
        val out = ByteArrayOutputStream()
        c.download("p1") { out }; advanceUntilIdle()
        assertEquals(true, c.state.value.downloaded); assertArrayEquals(byteArrayOf(1, 2, 3), out.toByteArray())
        c.bind("p1") // the screen binding afterwards keeps the result
        assertEquals(true, c.state.value.downloaded)
    }

    @Test fun httpMappingAndFileName() {
        assertEquals(CodeFailure.SIGN_IN, CodeRepository.mapHttp(401, null))
        assertEquals(CodeFailure.HIDDEN, CodeRepository.mapHttp(404, "{\"error\":\"Not found\"}"))
        assertEquals(CodeFailure.NO_FILES, CodeRepository.mapHttp(404, "{\"code\":\"no_files\"}"))
        assertEquals(CodeFailure.BUSY, CodeRepository.mapHttp(503, "{\"code\":\"busy\"}"))
        assertEquals(CodeFailure.UNAVAILABLE, CodeRepository.mapHttp(503, null))
        assertEquals(CodeFailure.RATE_LIMITED, CodeRepository.mapHttp(429, null))
        assertEquals("my-shop.zip", CodeRepository.zipFileName("My Shop!"))
        assertEquals("app.zip", CodeRepository.zipFileName("../\"/"))
        assertEquals("app.zip", CodeRepository.zipFileName(null))
    }
}
