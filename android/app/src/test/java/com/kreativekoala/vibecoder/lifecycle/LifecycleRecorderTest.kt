package com.kreativekoala.vibecoder.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class LifecycleRecorderTest {
    private val day = 86_400_000L
    private var n = 0
    private fun recorder(store: JsonStore = InMemoryJsonStore()) = LifecycleRecorder(store) { "id-${++n}" }

    @Test fun `first session makes an id and reports no previous session`() {
        val r = recorder()
        assertNull(r.onSessionStart(10 * day))
        val s = r.snapshot()
        assertEquals("id-1", s.installId); assertEquals(1, s.sessions); assertEquals(10L, s.firstDay)
    }

    @Test fun `later sessions report days since the previous one and keep the id`() {
        val r = recorder()
        r.onSessionStart(10 * day)
        assertEquals(0L, r.onSessionStart(10 * day + 5_000))
        assertEquals(20L, r.onSessionStart(30 * day))
        assertEquals(3, r.snapshot().sessions); assertEquals("id-1", r.snapshot().installId)
    }

    @Test fun `screen keeps only the route name and rejects anything that is not a short id`() {
        val r = recorder()
        r.onScreen("project/{projectId}"); assertEquals("project", r.snapshot().lastScreen)
        r.onScreen("browse/preview/9f2c-app-id"); assertEquals("browse", r.snapshot().lastScreen)
        r.onScreen("create?x=1"); assertEquals("create", r.snapshot().lastScreen)
        r.onScreen("Some Free Text With Spaces"); assertEquals("create", r.snapshot().lastScreen)
        r.onScreen(null); r.onScreen(""); assertEquals("create", r.snapshot().lastScreen)
        r.onScreen("a".repeat(33)); assertEquals("create", r.snapshot().lastScreen)
    }

    @Test fun `error code is kept lowercase and bad codes are ignored`() {
        val r = recorder()
        r.onError("BUILD_FAILED"); assertEquals("build_failed", r.snapshot().lastError)
        r.onError("has space"); r.onError("a@b.com"); assertEquals("build_failed", r.snapshot().lastError)
    }

    @Test fun `heartbeat is due once per UTC day`() {
        val r = recorder(); r.onSessionStart(10 * day + 1000)
        assertTrue(r.heartbeatDue(10 * day + 2000))
        r.markHeartbeatSent(10 * day + 2000)
        assertFalse(r.heartbeatDue(10 * day + 80_000_000L)) // same day
        assertTrue(r.heartbeatDue(11 * day)) // next day
    }

    @Test fun `no heartbeat before the install has an id`() {
        assertFalse(recorder().heartbeatDue(10 * day))
    }

    @Test fun `failures back off 6h 12h then 24h and a success clears them`() {
        val r = recorder(); r.onSessionStart(10 * day)
        val t = 10 * day + 1000
        val h = 3_600_000L
        r.markHeartbeatFailed(t); assertFalse(r.heartbeatDue(t + 5 * h)); assertTrue(r.heartbeatDue(t + 6 * h))
        r.markHeartbeatFailed(t); assertFalse(r.heartbeatDue(t + 11 * h)); assertTrue(r.heartbeatDue(t + 12 * h))
        r.markHeartbeatFailed(t); assertFalse(r.heartbeatDue(t + 23 * h)); assertTrue(r.heartbeatDue(t + 24 * h))
        r.markHeartbeatFailed(t); assertFalse(r.heartbeatDue(t + 23 * h)) // stays at 24 h
        r.markHeartbeatSent(t + 25 * h)
        assertEquals(0, r.snapshot().failures); assertEquals(0L, r.snapshot().retryNotBeforeMs)
    }

    @Test fun `state survives a restart through the store`() {
        val store = InMemoryJsonStore()
        recorder(store).apply { onSessionStart(10 * day); onScreen("create"); onError("build_failed") }
        val again = recorder(store)
        assertEquals("id-1", again.snapshot().installId); assertEquals("create", again.snapshot().lastScreen)
        assertEquals("build_failed", again.snapshot().lastError)
        assertEquals(5L, again.onSessionStart(15 * day))
    }

    @Test fun `wipe forgets everything and the next id is new`() {
        val store = InMemoryJsonStore()
        val r = recorder(store)
        r.onSessionStart(10 * day); val old = r.installId()
        r.wipe()
        assertNull(store.load()); assertEquals("", r.snapshot().installId)
        assertNotEquals(old, r.installId())
    }

    @Test fun `a damaged state file starts clean instead of crashing`() {
        assertEquals("", recorder(InMemoryJsonStore("{not json")).snapshot().installId)
    }

    @Test fun `file store round trips and clears`() {
        val f = File.createTempFile("lifecycle", ".json").apply { delete(); deleteOnExit() }
        val s = FileJsonStore(f)
        assertNull(s.load())
        s.save("""{"a":1}"""); assertEquals("""{"a":1}""", s.load())
        s.clear(); assertNull(s.load())
    }
}
