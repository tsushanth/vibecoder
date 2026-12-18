package com.kreativekoala.vibecoder.data.model

import com.google.gson.Gson
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NextStepsParserTest {
    private fun parse(json: String) = NextStepsParser.parse(JsonParser.parseString(json))
    private fun item(id: String) = """{"id":"$id","label":"L $id","prompt":"P $id"}"""

    @Test fun readsOneToThreeItemsInOrder() {
        val got = parse("[${item("dark_mode")},${item("chart")}]")
        assertEquals(listOf("dark_mode", "chart"), got.map { it.id })
        assertEquals(NextStepItem("dark_mode", "L dark_mode", "P dark_mode"), got[0])
    }

    @Test fun dropsMalformedItemsAndKeepsTheRest() {
        val got = parse(
            """[ "text", 5, null, {"id":"a"}, {"id":"","label":"x","prompt":"y"}, {"id":"b","label":"  ","prompt":"y"},
               {"id":"c","label":"x","prompt":7}, {"id":3,"label":"x","prompt":"y"}, ${item("ok")} ]"""
        )
        assertEquals(listOf("ok"), got.map { it.id })
    }

    @Test fun keepsAtMostThreeValidItems() {
        val got = parse("[{\"id\":\"bad\"},${item("a")},${item("b")},${item("c")},${item("d")},${item("e")}]")
        assertEquals(listOf("a", "b", "c"), got.map { it.id })
    }

    @Test fun aRepeatedIdIsShownOnce() {
        assertEquals(listOf("a", "b"), parse("[${item("a")},${item("a")},${item("b")}]").map { it.id })
    }

    @Test fun anythingThatIsNotAnArrayIsNothing() {
        assertTrue(NextStepsParser.parse(null).isEmpty())
        assertTrue(parse("null").isEmpty())
        assertTrue(parse("\"dark_mode\"").isEmpty())
        assertTrue(parse("{\"id\":\"a\",\"label\":\"x\",\"prompt\":\"y\"}").isEmpty())
        assertTrue(parse("[]").isEmpty())
    }

    @Test fun anOddShapeNeverFailsTheResultItSitsIn() {
        val gson = Gson()
        for (odd in listOf("\"x\"", "7", "{\"a\":1}", "[1,2]", "[\"x\"]", "null")) {
            val result = gson.fromJson("""{"success":true,"bundle":"b","nextSteps":$odd,"summary":"s"}""", SseEvent.Result::class.java)
            assertTrue(NextStepsParser.parse(result.nextSteps).isEmpty())
            val progress = gson.fromJson("""{"status":"ready","nextSteps":$odd}""", ProjectProgress::class.java)
            assertTrue(NextStepsParser.parse(progress.nextSteps).isEmpty())
        }
    }

    @Test fun theFieldsAreReadFromTheProgressPayloadAndTheTweakResult() {
        val gson = Gson()
        val steps = "[${item("search")},${item("faq")}]"
        val progress = gson.fromJson("""{"status":"ready","notes":{"changed":"c"},"nextSteps":$steps,"summary":"One line"}""", ProjectProgress::class.java)
        assertEquals(listOf("search", "faq"), NextStepsParser.parse(progress.nextSteps).map { it.id })
        assertEquals("One line", progress.summary)
        val result = gson.fromJson("""{"success":true,"bundle":"b","nextSteps":$steps}""", SseEvent.Result::class.java)
        assertEquals(listOf("search", "faq"), NextStepsParser.parse(result.nextSteps).map { it.id })
    }

    @Test fun withoutTheFieldsNothingChanges() {
        val gson = Gson()
        val progress = gson.fromJson("""{"status":"ready","notes":{"changed":"c"}}""", ProjectProgress::class.java)
        assertNull(progress.nextSteps)
        assertNull(progress.summary)
        assertEquals("c", progress.notes?.changed)
        val result = gson.fromJson("""{"success":true,"bundle":"b"}""", SseEvent.Result::class.java)
        assertNull(result.nextSteps)
        assertTrue(NextStepsParser.parse(result.nextSteps).isEmpty())
        assertTrue(TweakOutcome(notes = BuildNotes(changed = "c")).nextSteps.isEmpty())
    }

    @Test fun theAppAsksForTheSuggestionsOnEveryPathThatCanReturnThem() {
        assertTrue("nextSteps" in BUILD_CAPABILITIES)
        assertTrue("nextSteps" in TWEAK_CAPABILITIES)
        assertTrue("nextSteps" in ANSWER_CAPABILITIES)
        // what the app already asked for is still asked for
        assertTrue(BUILD_CAPABILITIES.containsAll(listOf("ask", "notes", "answer")))
        assertTrue(TWEAK_CAPABILITIES.containsAll(listOf("notes", "answer")))
        assertTrue(ANSWER_CAPABILITIES.containsAll(listOf("ask", "notes")))
    }

    @Test fun eventBodiesCarryOnlyTheFieldsOfTheirAction() {
        val gson = Gson()
        val shown = JsonParser.parseString(gson.toJson(NextStepEventRequest(action = "suggest_shown", via = "next_step_chip", count = 3))).asJsonObject
        assertEquals(setOf("action", "via", "count"), shown.keySet())
        val tapped = JsonParser.parseString(gson.toJson(NextStepEventRequest(action = "suggest_tapped", via = "next_step_chip", slot = 1, idea = "chart"))).asJsonObject
        assertEquals(setOf("action", "via", "slot", "idea"), tapped.keySet())
        // an older event is unchanged
        val old = JsonParser.parseString(gson.toJson(NextStepEventRequest(action = "tweak_shown", via = "next_step", category = "games"))).asJsonObject
        assertEquals(setOf("action", "via", "category"), old.keySet())
        assertFalse(old.has("idea"))
    }
}
