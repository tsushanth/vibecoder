package com.kreativekoala.vibecoder.ui.preview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PreviewDeviceAccessTest {
    @Test fun onlyTheUnpackedBundlesOwnPagesAreHome() {
        val dir = File(System.getProperty("java.io.tmpdir"), "projects/abc")
        val home = PreviewHome.bundle(dir)
        assertTrue(home.isHome("file://${dir.absolutePath}/index.html", "file:///"))
        assertTrue(home.isHome("file://${dir.absolutePath}/pages/b.html#x", "file://"))
        assertFalse(home.isHome("file://${dir.absolutePath}-other/index.html", "file:///"))
        assertFalse(home.isHome("file://${dir.absolutePath}/../other/index.html", "file:///"))
        assertFalse(home.isHome("https://elsewhere.example/", "https://elsewhere.example"))
        assertFalse("a web frame inside the bundle's page", home.isHome("file://${dir.absolutePath}/index.html", "https://elsewhere.example"))
        assertFalse(home.isHome(null, "file:///"))
    }

    @Test fun onlyThePreviewSitesOwnPagesAreHome() {
        val home = PreviewHome.site("https://prev-1.vibebuild.cc")
        assertTrue(home.isHome("https://prev-1.vibebuild.cc/", "https://prev-1.vibebuild.cc/"))
        assertTrue(home.isHome("https://prev-1.vibebuild.cc/page", "https://PREV-1.vibebuild.cc"))
        assertFalse("another published app", home.isHome("https://other.vibebuild.cc/", "https://other.vibebuild.cc"))
        assertFalse("a frame from elsewhere", home.isHome("https://prev-1.vibebuild.cc/", "https://other.vibebuild.cc"))
        assertFalse(home.isHome("http://prev-1.vibebuild.cc/", "http://prev-1.vibebuild.cc"))
        assertFalse(PreviewHome.site("http://prev-1.vibebuild.cc").isHome("http://prev-1.vibebuild.cc/", "http://prev-1.vibebuild.cc"))
        val shared = PreviewHome.site("https://deploy.example/p/preview-1/")
        assertTrue(shared.isHome("https://deploy.example/p/preview-1/", "https://deploy.example"))
        assertFalse("a neighbour on the same host", shared.isHome("https://deploy.example/p/preview-2/", "https://deploy.example"))
    }

    @Test fun acceptListsBecomePickerTypes() {
        val known = mapOf("pdf" to "application/pdf", "csv" to "text/csv")
        fun types(vararg a: String) = pickerTypes(arrayOf(*a)) { known[it] }
        assertEquals(listOf("*/*"), types(""))
        assertEquals(listOf("*/*"), pickerTypes(null) { null })
        assertEquals(listOf("image/*"), types("image/*"))
        assertEquals(listOf("image/*", "application/pdf"), types("image/*,.pdf"))
        assertEquals(listOf("text/csv"), types(".CSV", "text/csv"))
        assertEquals(listOf("*/*"), types("image/*", ".unknown"))
    }

    @Test fun permissionRequestsWaitTheirTurn() {
        val granted = mutableSetOf<String>()
        val dialogs = mutableListOf<List<String>>()
        val done = mutableListOf<String>()
        val queue = PermissionQueue({ it in granted }) { dialogs.add(it) }
        queue.ask(listOf("camera")) { done.add("first") }
        queue.ask(listOf("location")) { done.add("second") }
        queue.ask(listOf("camera")) { done.add("third") }
        assertEquals(listOf(listOf("camera")), dialogs)
        granted.add("camera"); queue.answered()
        assertEquals(listOf("first"), done)
        assertEquals(listOf(listOf("camera"), listOf("location")), dialogs)
        queue.answered() // refused
        assertEquals("an already granted request needs no dialog", listOf("first", "second", "third"), done)
        queue.ask(emptyList()) { done.add("fourth") }
        assertEquals("fourth", done.last())
        assertEquals(2, dialogs.size)
    }
}
