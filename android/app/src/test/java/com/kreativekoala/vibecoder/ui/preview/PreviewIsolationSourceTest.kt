package com.kreativekoala.vibecoder.ui.preview

import com.kreativekoala.vibecoder.data.remote.AccessTokenProvider
import com.kreativekoala.vibecoder.data.remote.AuthInterceptor
import com.kreativekoala.vibecoder.di.AppModule
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The on-device proof is androidTest/PreviewIsolationTest; these keep the parts of it a unit test can see. */
class PreviewIsolationSourceTest {

    @Test fun theServerIsToldThatPreviewsAreIsolated() {
        val server = MockWebServer().also { it.start() }
        try {
            server.enqueue(MockResponse())
            val client = AppModule.buildOkHttpClient(AuthInterceptor(object : AccessTokenProvider { override fun tokenFor(host: String): String? = null }), com.kreativekoala.vibecoder.data.remote.OfflineInterceptor { false }, debug = true)
            client.newCall(Request.Builder().url(server.url("/")).build()).execute().close()
            val sent = server.takeRequest()
            assertEquals("1", sent.getHeader("x-preview-isolated"))
            assertEquals("android", sent.getHeader("x-platform"))
        } finally {
            server.shutdown()
        }
    }

    @Test fun eachAppSomebodyElseWroteGetsItsOwnOrigin() {
        val a = PreviewOrigin.host("01234567-89AB-cdef-0123-456789abcdef")
        assertEquals("01234567-89ab-cdef-0123-456789abcdef.preview.vibebuild.invalid", a)
        assertNotEquals(a, PreviewOrigin.host("fedcba98-7654-3210-fedc-ba9876543210"))
        assertNotEquals(a, PreviewOrigin.host(PreviewOrigin.OWN))
    }

    @Test fun anIdCannotNameAnotherHost() {
        for (id in listOf("evil.example/..", "a@b.example", "vibebuild.cc#", "", "---")) {
            val host = PreviewOrigin.host(id)
            assertTrue(host, host.endsWith(".preview.vibebuild.invalid"))
            assertFalse(host, host.removeSuffix(".preview.vibebuild.invalid").any { it == '.' || it == '/' || it == '@' || it == '#' })
        }
    }

    @Test fun noWebViewInTheAppIsAllowedToReadFiles() {
        val sources = File("src/main/java").walkTopDown().filter { it.extension == "kt" }.map { it.readText() }.joinToString("\n")
        assertFalse(Regex("""allow(FileAccess|ContentAccess|FileAccessFromFileURLs|UniversalAccessFromFileURLs)\s*=\s*true""").containsMatchIn(sources))
        assertFalse(sources.contains("\"file://"))
    }
}
