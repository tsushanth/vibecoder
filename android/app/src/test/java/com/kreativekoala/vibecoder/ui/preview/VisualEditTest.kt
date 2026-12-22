package com.kreativekoala.vibecoder.ui.preview

import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
@org.robolectric.annotation.Config(sdk = [35], application = android.app.Application::class) // org.json is a stub in plain JVM tests
class VisualEditTest {
    private val el = PickedElement("h1", "Fresh bread", "header > h1.title", "<h1 class=\"title\">Fresh bread</h1>", "rgb(17, 17, 17)", "rgba(0, 0, 0, 0)")

    @Test fun parsesOnlyOwnPickLines() {
        val line = VisualEdit.PREFIX + """{"tag":"H1","text":"Fresh bread","path":"header > h1.title","html":"<h1 class=\"title\">Fresh bread</h1>","color":"rgb(17, 17, 17)","bg":"rgba(0, 0, 0, 0)"}"""
        assertEquals(el, VisualEdit.parse(line))
        assertNull(VisualEdit.parse("Uncaught Error"))
        assertNull(VisualEdit.parse(VisualEdit.PREFIX + "not json"))
        assertNull(VisualEdit.parse(VisualEdit.PREFIX + """{"tag":"<script>"}"""))
        assertTrue(VisualEdit.parse(VisualEdit.PREFIX + """{"tag":"p","text":"${"a\u202e".repeat(300)}"}""")!!.text.let { it.length <= 200 && '\u202e' !in it })
    }

    @Test fun wordsMatchTheWebAppAndFitTheLimit() {
        val w = VisualEdit.scopedChange("make it bigger", el)
        assertTrue(w.startsWith("make it bigger\n\nChange only this one element of the page and leave everything else as it is.\nElement: <h1>\nWhere: header > h1.title"))
        assertTrue(VisualEdit.scopedChange("w".repeat(1990), el).length <= 2000)
        assertTrue(VisualEdit.textChange(el, "  Warm   bread ").contains("from \"Fresh bread\" to \"Warm bread\""))
        assertTrue(VisualEdit.colourChange(el, true, "#FF0000").contains("background colour of this element #ff0000"))
        assertTrue(VisualEdit.colourChange(el, false, "red; x").contains("#000000"))
        assertEquals("<h1> “Fresh bread”", VisualEdit.label(el))
        assertTrue(VisualEdit.start().contains("window.__vbPick(true)"))
    }
}
