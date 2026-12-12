package com.kreativekoala.vibecoder.lifecycle

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import java.io.IOException
import javax.xml.parsers.DocumentBuilderFactory

class DataDeletionTest {
    private val iid = "11111111-1111-4111-8111-111111111111"
    private val base = "https://x.supabase.co/functions/v1/lifecycle"

    private class Fake(var code: Int = 200, var fail: Exception? = null) : HttpPoster {
        val calls = ArrayList<Triple<String, Map<String, String>, String>>()
        override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResult {
            calls += Triple(url, headers, String(body))
            fail?.let { throw it }
            return HttpResult(code)
        }
    }

    @Test fun `delete posts the app and install id to the delete path with the key`() {
        val fake = Fake(200)
        assertEquals(SendOutcome.SENT, LifecycleSender(base, "k123", fake).post(LifecycleSender.DELETE, LifecycleDeletion.requestBody(iid)))
        val (url, headers, body) = fake.calls.single()
        assertEquals("$base/v1/delete", url); assertEquals("k123", headers["X-Report-Key"])
        val o = JSONObject(body)
        assertEquals(setOf("app", "iid"), o.keys().asSequence().toSet()); assertEquals("vibebuild", o.getString("app")); assertEquals(iid, o.getString("iid"))
    }

    @Test fun `capture switches off only after the server confirms with a 2xx`() {
        var stopped = 0
        fun run(f: Fake) = LifecycleDeletion.deleteMyData(true, iid, { LifecycleSender(base, "k", f).post(LifecycleSender.DELETE, it) }) { stopped++ }
        assertEquals(DeleteOutcome.DELETED, run(Fake(200)))
        assertEquals(1, stopped)
        for (code in listOf(400, 403, 404, 410, 429, 500, 503)) assertEquals("$code", DeleteOutcome.FAILED, run(Fake(code)))
        assertEquals(DeleteOutcome.FAILED, run(Fake(fail = IOException("offline"))))
        assertEquals("a failed delete must leave capture on so the person can retry", 1, stopped)
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, iid, { throw IllegalStateException("x") }) { stopped++ })
        assertEquals(1, stopped)
    }

    @Test fun `deleting twice is fine for the client, the second answer is also a success`() {
        val f = Fake(200)
        repeat(2) { assertEquals(DeleteOutcome.DELETED, LifecycleDeletion.deleteMyData(true, iid, { LifecycleSender(base, "k", f).post(LifecycleSender.DELETE, it) }) {}) }
    }

    @Test fun `nothing to delete while capture is off or there is no id, and no request is made`() {
        val f = Fake(); var stopped = 0
        val send = { b: String -> LifecycleSender(base, "k", f).post(LifecycleSender.DELETE, b) }
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(false, iid, send) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, null, send) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, "", send) { stopped++ })
        assertTrue(f.calls.isEmpty()); assertEquals(0, stopped)
    }

    @Test fun `a 410 means the install was deleted, on a heartbeat or an answer`() {
        assertEquals(SendOutcome.DELETED, LifecycleSender(base, "k", Fake(410)).post(LifecycleSender.HEARTBEAT, "{}"))
        assertEquals(SendOutcome.DELETED, LifecycleSender(base, "k", Fake(410)).post(LifecycleSender.SIGNAL, "{}"))
        assertEquals(SendOutcome.DROP, LifecycleSender(base, "k", Fake(403)).post(LifecycleSender.SIGNAL, "{}"))
    }

    @Test fun `heartbeat outcomes - sent and failed keep their back-off, a 410 stops capture and leaves the back-off alone`() {
        val r = LifecycleRecorder(InMemoryJsonStore(), { iid })
        var stopped = 0
        val day = 20_000L * 86_400_000L
        r.installId()
        LifecycleDeletion.afterHeartbeat(SendOutcome.RETRY_LATER, r, day) { stopped++ }
        assertEquals(1, r.snapshot().failures); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.SENT, r, day) { stopped++ }
        assertEquals(0, r.snapshot().failures); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.DROP, r, day) { stopped++ }
        assertEquals(1, r.snapshot().failures); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.DELETED, r, day) { stopped++ }
        assertEquals(1, stopped)
    }

    @Test fun `the delete request body carries nothing but the app and the install id`() {
        val b = LifecycleDeletion.requestBody(iid)
        assertTrue(b.length < 120); assertFalse(b.contains("model"))
    }

    private fun appFile(path: String): File =
        listOf(File(path), File("app/$path"), File("android/app/$path")).firstOrNull { it.exists() } ?: error("cannot find $path")

    @Test fun `the manifest allows the boot permission (owner 2026-12-11) and still removes FOREGROUND_SERVICE`() {
        val manifest = appFile("src/main/AndroidManifest.xml").readText()
        assertTrue(Regex("""<uses-permission\s+android:name="android\.permission\.RECEIVE_BOOT_COMPLETED"\s*/>""").containsMatchIn(manifest))
        assertFalse(Regex("""RECEIVE_BOOT_COMPLETED"\s+tools:node="remove"""").containsMatchIn(manifest))
        assertTrue(Regex("""<uses-permission\s+android:name="android\.permission\.FOREGROUND_SERVICE"\s+tools:node="remove"\s*/>""").containsMatchIn(manifest))
    }

    @Test fun `every shipped language has the delete strings with the install id placeholder`() {
        val keys = listOf("lifecycle_delete_title", "lifecycle_delete_subtitle", "lifecycle_delete_id", "lifecycle_delete_confirm_title",
            "lifecycle_delete_confirm_body", "lifecycle_delete_confirm_ok", "lifecycle_delete_cancel", "lifecycle_delete_done", "lifecycle_delete_failed")
        val dirs = appFile("src/main/res").listFiles { f -> f.isDirectory && (f.name == "values" || f.name.startsWith("values-")) && File(f, "strings.xml").exists() }!!
        assertTrue("expected the base and many locales, found ${dirs.size}", dirs.size >= 70)
        for (d in dirs) {
            val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(d, "strings.xml")).documentElement
            val list = root.getElementsByTagName("string")
            val m = (0 until list.length).map { list.item(it) as Element }.associate { it.getAttribute("name") to it.textContent }
            for (k in keys) assertTrue("${d.name} missing $k", !m[k].isNullOrBlank())
            assertTrue("${d.name} id placeholder", m["lifecycle_delete_id"]!!.contains("%1\$s"))
            assertTrue("${d.name} body placeholder", m["lifecycle_delete_confirm_body"]!!.contains("%1\$s"))
        }
    }
}
