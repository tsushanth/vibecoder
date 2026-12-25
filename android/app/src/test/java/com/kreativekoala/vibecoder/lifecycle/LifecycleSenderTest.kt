package com.kreativekoala.vibecoder.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class LifecycleSenderTest {
    private class Fake(var code: Int = 200, var fail: Exception? = null) : HttpPoster {
        val calls = ArrayList<Triple<String, Map<String, String>, String>>()
        override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResult {
            calls += Triple(url, headers, String(body))
            fail?.let { throw it }
            return HttpResult(code)
        }
    }

    private val base = "https://x.supabase.co/functions/v1/lifecycle"

    @Test fun `the shipped defaults are inert`() {
        val fake = Fake()
        val s = LifecycleSender("", "", fake)
        assertFalse(s.configured)
        assertEquals(SendOutcome.RETRY_LATER, s.post(LifecycleSender.HEARTBEAT, "{}"))
        assertTrue("nothing may be sent with an empty URL and key", fake.calls.isEmpty())
    }

    @Test fun `an empty key sends nothing even with a URL`() {
        val fake = Fake()
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender(base, " ", fake).post(LifecycleSender.SIGNAL, "{}"))
        assertTrue(fake.calls.isEmpty())
    }

    @Test fun `only https is accepted, http only for localhost`() {
        assertNull(LifecycleSender.validBase("http://example.com/x"))
        assertNull(LifecycleSender.validBase("ftp://example.com"))
        assertNull(LifecycleSender.validBase("not a url"))
        assertEquals("http://localhost:8080/f", LifecycleSender.validBase("http://localhost:8080/f/"))
        assertEquals(base, LifecycleSender.validBase("$base/"))
    }

    @Test fun `posts to the heartbeat path with the key header`() {
        val fake = Fake()
        assertEquals(SendOutcome.SENT, LifecycleSender("$base/", "KEY12345", fake).post(LifecycleSender.HEARTBEAT, """{"a":1}"""))
        val (url, headers, body) = fake.calls.single()
        assertEquals("$base/v1/heartbeat", url); assertEquals("KEY12345", headers["X-Report-Key"]); assertEquals("""{"a":1}""", body)
        assertTrue(headers["Content-Type"]!!.startsWith("application/json"))
    }

    @Test fun `answers go to the signal path`() {
        val fake = Fake()
        LifecycleSender(base, "KEY12345", fake).post(LifecycleSender.SIGNAL, "{}")
        assertEquals("$base/v1/signal", fake.calls.single().first)
    }

    @Test fun `status codes map to sent, retry or drop`() {
        fun out(code: Int) = LifecycleSender(base, "KEY12345", Fake(code)).post(LifecycleSender.SIGNAL, "{}")
        assertEquals(SendOutcome.SENT, out(200)); assertEquals(SendOutcome.SENT, out(204))
        for (c in listOf(408, 429, 500, 503)) assertEquals("code $c", SendOutcome.RETRY_LATER, out(c))
        for (c in listOf(400, 403, 404, 413)) assertEquals("code $c", SendOutcome.DROP, out(c))
    }

    @Test fun `network and runtime errors are swallowed as retry`() {
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender(base, "KEY12345", Fake(fail = IOException("down"))).post("/v1/signal", "{}"))
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender(base, "KEY12345", Fake(fail = IllegalStateException("x"))).post("/v1/signal", "{}"))
    }

    @Test fun `a body over 4 KB is dropped before it is sent`() {
        val fake = Fake()
        assertEquals(SendOutcome.DROP, LifecycleSender(base, "KEY12345", fake).post("/v1/signal", "x".repeat(4097)))
        assertTrue(fake.calls.isEmpty())
    }

    @Test fun `device extras are added to heartbeat and signal bodies but never to delete`() {
        val fake = Fake()
        try {
            LifecycleSender.extras = { mapOf("device_model" to "OnePlus OnePlus8Pro", "sdk_int" to 30, "installer" to null, "robot_suspect" to true, "app" to "evil") }
            val s = LifecycleSender(base, "key-123", fake)
            s.post(LifecycleSender.SIGNAL, """{"type":"event","app":"vibebuild"}""")
            val o = org.json.JSONObject(fake.calls.last().third)
            assertEquals("OnePlus OnePlus8Pro", o.getString("device_model"))
            assertEquals(30, o.getInt("sdk_int"))
            assertTrue(o.isNull("installer"))
            assertTrue(o.getBoolean("robot_suspect"))
            assertEquals("vibebuild", o.getString("app"))
            s.post(LifecycleSender.DELETE, """{"app":"vibebuild","iid":"x"}""")
            assertFalse(fake.calls.last().third.contains("device_model"))
            LifecycleSender.extras = { throw IllegalStateException() }
            s.post(LifecycleSender.SIGNAL, """{"a":1}""")
            assertEquals("""{"a":1}""", fake.calls.last().third)
        } finally {
            LifecycleSender.extras = null
        }
    }
}
