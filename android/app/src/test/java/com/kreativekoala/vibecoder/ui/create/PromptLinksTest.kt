package com.kreativekoala.vibecoder.ui.create

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PromptLinksTest {
    @Test fun linksAreFound() {
        assertTrue(PromptLinks.contains("like https://example.com"))
        assertTrue(PromptLinks.contains("HTTP://Example.com/page"))
        assertFalse(PromptLinks.contains("a todo app like example.com"))
    }

    @Test fun linksGoAndTheRestStays() {
        assertEquals(
            "A recipe app like but in green",
            PromptLinks.strip("A recipe app like https://example.com/recipes?x=1 but in green")
        )
        assertEquals("Two sites: and", PromptLinks.strip("Two sites: http://a.com and https://b.org/"))
    }

    @Test fun lineBreaksStay() {
        assertEquals("A habit tracker\n\nDark mode", PromptLinks.strip("A habit tracker https://x.io\n\n\n\nDark mode"))
    }

    @Test fun onlyLinksLeavesNothing() {
        assertEquals("", PromptLinks.strip("  https://example.com \n http://other.com  "))
    }

    @Test fun textWithoutLinksIsUnchanged() {
        assertEquals("A todo app", PromptLinks.strip("A todo app"))
    }
}
