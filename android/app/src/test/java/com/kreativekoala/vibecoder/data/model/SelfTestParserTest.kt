package com.kreativekoala.vibecoder.data.model

import com.google.gson.Gson
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SelfTestParserTest {
    private fun parse(json: String) = SelfTestParser.parse(JsonParser.parseString(json))

    @Test
    fun `keeps well-formed lines in the server's order and drops the rest`() {
        val list = parse(
            """{"lang":"es","machine":true,"headings":{"tested":"x"},
               "tested":[{"status":"passed","text":" Abre bien. "},{"status":"repaired","text":"Arreglado: guardar."},{"status":"verified","text":"never"},{"status":"passed","text":"  "},"str",3],
               "failed":[{"status":"not_repaired","text":"Borrar no funcionó."},{"status":"passed","text":"wrong block"},null],
               "untested":["Pagos.","",3,{"a":1}]}"""
        )!!
        assertEquals(listOf(SelfTestLine("passed", "Abre bien."), SelfTestLine("repaired", "Arreglado: guardar.")), list.tested)
        assertEquals(listOf(SelfTestLine("not_repaired", "Borrar no funcionó.")), list.failed)
        assertEquals(listOf("Pagos."), list.untested)
        assertTrue(list.machine)
    }

    @Test
    fun `nothing to show is null, and odd shapes never throw`() {
        assertNull(SelfTestParser.parse(null))
        assertNull(parse("[]"))
        assertNull(parse("\"text\""))
        assertNull(parse("""{"tested":[],"failed":[],"untested":[]}"""))
        assertNull(parse("""{"tested":"x","failed":{},"untested":7}"""))
        assertFalse(parse("""{"untested":["Payments."],"machine":"yes"}""")!!.machine)
    }

    @Test
    fun `at most twelve lines per block`() {
        val many = (1..20).joinToString(",") { "\"Line $it.\"" }
        assertEquals(SelfTestParser.MAX_LINES, parse("""{"untested":[$many]}""")!!.untested.size)
    }

    @Test
    fun `progress and stream results keep the field as raw JSON, and a new build asks for it`() {
        val p = Gson().fromJson("""{"status":"ready","selfTest":{"untested":["Payments."]}}""", ProjectProgress::class.java)
        assertEquals(listOf("Payments."), SelfTestParser.parse(p.selfTest)!!.untested)
        val r = Gson().fromJson("""{"bundle":"b","selfTest":"odd"}""", SseEvent.Result::class.java)
        assertNull(SelfTestParser.parse(r.selfTest))
        assertTrue("selfTest" in BUILD_CAPABILITIES)
        assertTrue("selfTest" in ANSWER_CAPABILITIES)
        assertFalse("selfTest" in TWEAK_CAPABILITIES)
    }
}
