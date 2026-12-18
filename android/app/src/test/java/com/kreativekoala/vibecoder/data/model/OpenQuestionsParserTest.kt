package com.kreativekoala.vibecoder.data.model

import com.google.gson.Gson
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OpenQuestionsParserTest {
    private fun parse(json: String) = OpenQuestionsParser.parse(JsonParser.parseString(json))
    private val shop = """{"id":"shop.whatsapp_number","status":"open","question":"¿A qué número?","usingNow":"Número de ejemplo","free":"Escribe tu número",
        "options":[{"id":"sample","label":"Número de ejemplo","result":"Los pedidos van a un número de ejemplo.","recommended":true},
                   {"id":"copy","label":"Copian el pedido","result":"Sin enlace.","recommended":false}]}"""
    private val poll = """{"id":"poll.voter_identity","status":"kept","question":"Who?","free":null,
        "options":[{"id":"name","label":"Just a name","recommended":true},{"id":"signin","label":"Sign in","recommended":false}]}"""

    @Test fun readsQuestionsWithTheRecommendedOptionAndStatus() {
        val got = parse("[$shop,$poll]")
        assertEquals(listOf("shop.whatsapp_number", "poll.voter_identity"), got.map { it.id })
        assertTrue(got[0].isOpen)
        assertEquals("Número de ejemplo", got[0].usingNow)
        assertEquals(listOf(true, false), got[0].options.map { it.recommended })
        assertEquals("Escribe tu número", got[0].free)
        assertEquals("kept", got[1].status)
        assertNull(got[1].free)
        assertEquals("Just a name", got[1].usingNow) // from the recommended option when the server sent none
    }

    @Test fun oddPayloadsNeverBreakTheResult() {
        assertTrue(parse("null").isEmpty())
        assertTrue(parse("{}").isEmpty())
        assertTrue(parse("\"x\"").isEmpty())
        assertTrue(parse("""[1,"a",{"id":"x"},{"id":"y","status":"weird","question":"q","options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}]""").isEmpty())
        // one option and no own words: nothing to choose
        assertTrue(parse("""[{"id":"z","status":"open","question":"q","options":[{"id":"a","label":"A","recommended":true}]}]""").isEmpty())
        // one option plus own words is fine
        assertEquals(1, parse("""[{"id":"z","status":"open","question":"q","free":"type","options":[{"id":"a","label":"A","recommended":true}]}]""").size)
    }

    @Test fun atMostThreeAndNoDuplicates() {
        val q = { id: String -> """{"id":"$id","status":"open","question":"q","options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}""" }
        assertEquals(listOf("a1", "a2", "a3"), parse("[${q("a1")},${q("a1")},${q("a2")},${q("a3")},${q("a4")}]").map { it.id })
    }

    @Test fun recommendedKeepsOtherOptionsAndWordsAreChanges() {
        val q = parse("[$shop]")[0]
        assertEquals(OpenAnswerPlan.Keep, OpenQuestionsParser.plan(q, optionId = "sample"))
        val change = OpenQuestionsParser.plan(q, optionId = "copy") as OpenAnswerPlan.Change
        assertEquals(OpenAnswer("shop.whatsapp_number", option = "copy"), change.answer)
        assertEquals("Copian el pedido", change.label)
        val typed = OpenQuestionsParser.plan(q, text = "  +34 600 123 456 ") as OpenAnswerPlan.Change
        assertEquals(OpenAnswer("shop.whatsapp_number", text = "+34 600 123 456"), typed.answer)
        assertNull(OpenQuestionsParser.plan(q, optionId = "nope"))
        assertNull(OpenQuestionsParser.plan(q, text = "   "))
        val long = OpenQuestionsParser.plan(q, text = "x".repeat(500)) as OpenAnswerPlan.Change
        assertEquals(OpenQuestionsParser.MAX_ANSWER_CHARS, long.answer.text!!.length)
        // no own words on a question without them
        assertNull(OpenQuestionsParser.plan(parse("[$poll]")[0].copy(status = "open"), text = "anything"))
    }

    @Test fun theTweakBodyCarriesTheAnswerAndLeavesItOutOtherwise() {
        val gson = Gson()
        val with = gson.toJson(TweakRequest(userId = "u", tweakDescription = "Copian el pedido", via = "open_question", openAnswer = OpenAnswer("shop.whatsapp_number", option = "copy")))
        assertTrue(with.contains("\"openAnswer\":{\"questionId\":\"shop.whatsapp_number\",\"option\":\"copy\"}"))
        assertFalse(gson.toJson(TweakRequest(userId = "u", tweakDescription = "x")).contains("openAnswer"))
        assertTrue(BUILD_CAPABILITIES.contains("openQuestions"))
        assertFalse("a change does not ask for open questions", TWEAK_CAPABILITIES.contains("openQuestions"))
    }

    @Test fun statusChangesOnlyTheOneQuestion() {
        val list = parse("[$shop,$poll]")
        val next = OpenQuestionsParser.withStatus(list, "shop.whatsapp_number", OpenQuestion.STATUS_CHANGING)
        assertEquals(listOf("changing", "kept"), next.map { it.status })
    }

    @Test fun progressAndResultKeepTheRawField() {
        val p = Gson().fromJson("""{"status":"ready","openQuestions":[$shop]}""", ProjectProgress::class.java)
        assertEquals(1, OpenQuestionsParser.parse(p.openQuestions).size)
        val r = Gson().fromJson("""{"bundle":"b","openQuestions":"oops"}""", SseEvent.Result::class.java)
        assertTrue(OpenQuestionsParser.parse(r.openQuestions).isEmpty())
    }
}
