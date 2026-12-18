package com.kreativekoala.vibecoder.ui.create

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PromptLimitTest {
    @Test fun theLimitIsTheServers() {
        assertEquals(2000, PromptLimit.MAX_CHARS)
        assertEquals(PromptLimit.Result("a".repeat(2000), cut = false), PromptLimit.apply("", "a".repeat(2000)))
    }

    @Test fun aLongPasteIsCutAndSaidSo() {
        val result = PromptLimit.apply("", "a".repeat(5000))
        assertEquals(2000, result.text.length)
        assertTrue(result.cut)
    }

    @Test fun typingIntoAFullBoxChangesNothing() {
        val full = "a".repeat(1999) + "z"
        val result = PromptLimit.apply(full, full.substring(0, 10) + "X" + full.substring(10))
        assertEquals(full, result.text)
        assertTrue(result.cut)
    }

    @Test fun aPasteInTheMiddleKeepsWhatWasAlreadyThere() {
        val old = "start " + "m".repeat(1980) + " end"
        val pasted = old.substring(0, 6) + "P".repeat(100) + old.substring(6)
        val result = PromptLimit.apply(old, pasted)
        assertEquals(2000, result.text.length)
        assertTrue(result.text.startsWith("start " + "P".repeat(10) + "m"))
        assertTrue(result.text.endsWith("m end"))
    }

    @Test fun anEmojiIsNeverCutInHalf() {
        val result = PromptLimit.apply("a".repeat(1999), "a".repeat(1999) + "😀")
        assertEquals("a".repeat(1999), result.text)
        assertTrue(result.cut)
        assertFalse(PromptLimit.apply("", "😀".repeat(1500)).text.last().isHighSurrogate())
    }

    @Test fun dictationFillsAnEmptyBox() {
        assertEquals("a todo app", PromptLimit.withDictation("", " a todo app "))
        assertEquals("a todo app", PromptLimit.withDictation("  ", "a todo app"))
    }

    @Test fun dictationIsAddedAfterWhatWasTyped() {
        assertEquals("Build a todo app with dark mode", PromptLimit.withDictation("Build a todo app ", "with dark mode"))
        assertEquals("keep me", PromptLimit.withDictation("keep me", "  "))
    }

    @Test fun dictationOverTheLimitKeepsTheTypedTextAndCutsTheRest() {
        val typed = "a".repeat(1995)
        val result = PromptLimit.apply(typed, PromptLimit.withDictation(typed, "hello world"))
        assertEquals(typed + " hell", result.text)
        assertTrue(result.cut)
    }

    @Test fun deletingFromAFullBoxIsAllowed() {
        assertEquals(PromptLimit.Result("a".repeat(1990), cut = false), PromptLimit.apply("a".repeat(2000), "a".repeat(1990)))
    }

    @Test fun `the counter of a change box shows only near the limit`() {
        assertFalse(PromptLimit.nearLimit(0))
        assertFalse(PromptLimit.nearLimit(1600))
        assertTrue(PromptLimit.nearLimit(1601))
        assertTrue(PromptLimit.nearLimit(2000))
    }

    // The server refuses a change over the limit (400), so every box that sends one must go through PromptLimit.apply.
    @Test fun `both change boxes keep to the limit`() {
        val root = java.io.File("src/main/java/com/kreativekoala/vibecoder/ui")
        for (file in listOf("create/BuildChat.kt", "preview/LivePreviewScreen.kt")) {
            assertTrue(file, java.io.File(root, file).readText().contains("PromptLimit.apply(tweakText, it)"))
        }
    }
}
