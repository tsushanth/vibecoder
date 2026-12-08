package com.kreativekoala.vibecoder.ui.nextstep

import com.kreativekoala.vibecoder.data.model.NextStepItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class NextStepIdeasTest {
    // The closed list and its English text (the contract with the API and the web client).
    private val english = linkedMapOf(
        "dark_mode" to "Add a dark mode with a switch that remembers my choice",
        "save_here" to "Save my entries on this device so they are still here next time",
        "export_csv" to "Let me export my entries to a CSV file",
        "chart" to "Add a chart of my entries over time",
        "search" to "Add a search box and filters to the list",
        "edit_delete" to "Let me edit and delete entries",
        "categories" to "Let me sort entries into categories",
        "stats" to "Show totals, averages and streaks",
        "goal" to "Let me set a goal and show my progress",
        "sound" to "Add sound effects with a mute button",
        "best_score" to "Keep my best score on this device",
        "levels" to "Add easy, medium and hard levels",
        "touch_controls" to "Add on-screen touch controls",
        "pause" to "Add a pause button",
        "share" to "Add a button to share my result",
        "mobile" to "Make the layout fit small phone screens better",
        "animations" to "Add smooth animations",
        "print" to "Add a print button with a clean layout",
        "undo" to "Add an undo button",
        "settings" to "Let me change the settings, like times and colors",
        "contact" to "Add a button that opens my email app to contact me",
        "faq" to "Add a questions and answers section",
        "colors" to "Let me pick the accent color",
        "reset" to "Add a reset button that asks before clearing",
        "quiz_more" to "Add more questions and a final score screen",
    )

    private fun item(id: String) = NextStepItem(id, "Server label $id", "Server prompt $id")

    @Test fun everyIdOfTheClosedListHasItsOwnString() {
        assertEquals(25, english.size)
        assertEquals(english.keys, NextStepIdeas.ids)
        val resources = english.keys.map { NextStepIdeas.stringFor(it) }
        resources.forEach { assertNotNull(it) }
        assertEquals("one string per id", 25, resources.toSet().size)
    }

    @Test fun aKnownIdShowsAndSendsTheLocalizedString() {
        val got = NextStepIdeas.resolve(item("dark_mode")) { res -> "local-$res" }
        val expected = "local-${NextStepIdeas.stringFor("dark_mode")}"
        assertEquals(ChipText(expected, expected), got)
        assertEquals("what is shown is what is sent", got.shown, got.sent)
    }

    @Test fun anUnknownIdShowsTheServerLabelAndSendsTheServerPrompt() {
        assertNull(NextStepIdeas.stringFor("brand_new_idea"))
        val got = NextStepIdeas.resolve(item("brand_new_idea")) { error("no resource is read for an unknown id") }
        assertEquals(ChipText("Server label brand_new_idea", "Server prompt brand_new_idea"), got)
    }

    @Test fun aBlankStringFallsBackToTheServerText() {
        assertEquals(ChipText("Server label chart", "Server prompt chart"), NextStepIdeas.resolve(item("chart")) { "  " })
    }

    @Test fun aRawIdIsNeverTheText() {
        for (id in english.keys) {
            val got = NextStepIdeas.resolve(item(id)) { "text" }
            assertTrue(!got.shown.contains(id) && !got.sent.contains(id))
        }
    }

    @Test fun theEnglishStringsAreTheContractTextAndEveryLanguageHasThem() {
        val resDir = listOf("src/main/res", "android/app/src/main/res").map { File(it) }.first { it.isDirectory }
        fun strings(f: File): Map<String, String> {
            val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(f).getElementsByTagName("string")
            return (0 until nodes.length).associate { nodes.item(it).attributes.getNamedItem("name").nodeValue to nodes.item(it).textContent }
        }
        val base = strings(File(resDir, "values/strings.xml"))
        assertEquals("What next?", base["nxt_title"])
        for ((id, text) in english) assertEquals(text, base["nxt_idea_$id"])
        val dirs = resDir.listFiles { f -> f.isDirectory && f.name.startsWith("values-") && File(f, "strings.xml").exists() }.orEmpty()
        assertTrue(dirs.size >= 70)
        for (d in dirs) {
            val loc = strings(File(d, "strings.xml"))
            assertTrue("${d.name} lacks nxt_title", !loc["nxt_title"].isNullOrBlank())
            for (id in english.keys) assertTrue("${d.name} lacks nxt_idea_$id", !loc["nxt_idea_$id"].isNullOrBlank())
        }
    }
}
