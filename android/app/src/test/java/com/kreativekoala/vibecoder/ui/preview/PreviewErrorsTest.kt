package com.kreativekoala.vibecoder.ui.preview

import android.webkit.ConsoleMessage
import com.google.gson.Gson
import com.kreativekoala.vibecoder.data.model.RuntimeError
import com.kreativekoala.vibecoder.data.model.TweakRequest
import io.mockk.every
import io.mockk.mockk
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PreviewErrorsTest {

    private val home = "https://own.preview.vibebuild.invalid/index.html"
    private val thrown = "Uncaught TypeError: Cannot read properties of null (reading 'value')"

    private fun read(message: String?, isError: Boolean = true, source: String? = home) = PreviewErrors.fromConsole(isError, message, source, home)

    @Test fun anUncaughtErrorOfTheAppItselfCounts() {
        assertEquals(thrown, read(thrown))
        assertEquals("Uncaught (in promise) Error: boom", read("Uncaught (in promise) Error: boom", source = "https://own.preview.vibebuild.invalid/js/app.js"))
    }

    @Test fun loggingWarningsAndOtherPagesDoNot() {
        assertNull(read("something failed"))
        assertNull(read(thrown, isError = false))
        assertNull(read(null))
        assertNull(read(thrown, source = "https://elsewhere.example/"))
        assertNull(read(thrown, source = ""))
        assertNull(read(thrown, source = null))
    }

    @Test fun whatThePreviewItselfCausesOrIsHarmlessDoesNot() {
        for (m in listOf(
            "Uncaught (in promise) NotAllowedError: play() failed because the user didn't interact with the document first.",
            "Uncaught (in promise) AbortError: The play() request was interrupted",
            "Uncaught (in promise) Error: vibe: app id unknown (set window.VIBE_APP_ID for custom domains)",
            "Uncaught SecurityError: The document is sandboxed",
        )) assertNull(m, read(m))
    }

    @Test fun oneBoundedLine() {
        val long = read("Uncaught Error: a\nb‮" + "x".repeat(1000))!!
        assertTrue(long.length <= 300)
        assertFalse(long.contains('\n') || long.contains('‮'))
    }

    @Test fun listedOnceEachAndAtMostFive() {
        var list = PreviewErrors.add(emptyList(), "a")
        assertEquals(list, PreviewErrors.add(list, "a"))
        for (i in 0 until 20) list = PreviewErrors.add(list, "e$i")
        assertEquals(PreviewErrors.MAX, list.size)
    }

    @Test fun theShortLineDropsTheBrowserPrefix() {
        assertEquals("TypeError: x", PreviewErrors.short("Uncaught TypeError: x"))
        assertEquals(120, PreviewErrors.short("y".repeat(500)).length)
    }

    private fun console(message: String, level: ConsoleMessage.MessageLevel) = mockk<ConsoleMessage> {
        every { messageLevel() } returns level
        every { this@mockk.message() } returns message
        every { sourceId() } returns home
    }

    @Test fun theViewPassesErrorsOnOnlyWhenAsked() {
        val client = FilePickerChromeClient(home, "com.kreativekoala.vibecoder", { null }) { null }
        assertFalse(client.onConsoleMessage(console(thrown, ConsoleMessage.MessageLevel.ERROR))) // nobody asked: nothing happens
        val told = mutableListOf<String>()
        client.onError = { told.add(it) }
        assertFalse(client.onConsoleMessage(console(thrown, ConsoleMessage.MessageLevel.ERROR)))
        client.onConsoleMessage(console("Uncaught but only a warning", ConsoleMessage.MessageLevel.WARNING))
        assertEquals(listOf(thrown), told)
    }

    @Test fun aFixCarriesTheErrorsAndAnOrdinaryChangeDoesNot() {
        val gson = Gson()
        assertFalse(gson.toJson(TweakRequest("u", "bigger")).contains("runtimeErrors"))
        assertTrue(gson.toJson(TweakRequest("u", "fix", runtimeErrors = listOf(RuntimeError(thrown)))).contains("\"runtimeErrors\":[{\"message\":"))
    }
}
