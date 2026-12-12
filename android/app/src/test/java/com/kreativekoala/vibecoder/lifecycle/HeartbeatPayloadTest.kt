package com.kreativekoala.vibecoder.lifecycle

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HeartbeatPayloadTest {
    private val state = LifecycleState(installId = "3f0c8a52-6a0e-4c86-8f43-0d7f6f7f2a11", sessions = 7, lastScreen = "create", lastError = "build_failed")
    private val facts = DeviceFacts("2.7.16", 92, 34, "Pixel 8", "us", "en", 20_800L)

    @Test fun `the keys that can leave the phone are exactly the documented list`() {
        val o = JSONObject(HeartbeatPayload.build(state, facts, HeartbeatPayload.BASIS_NOTICE))
        assertEquals(HeartbeatPayload.KEYS, o.keys().asSequence().toSet())
    }

    @Test fun `values are the documented ones and nothing else`() {
        val o = JSONObject(HeartbeatPayload.build(state, facts, HeartbeatPayload.BASIS_NOTICE))
        assertEquals("vibebuild", o.getString("app")); assertEquals(state.installId, o.getString("iid"))
        assertEquals("2.7.16", o.getString("ver")); assertEquals(92, o.getInt("vc")); assertEquals(34, o.getInt("os"))
        assertEquals("Pixel 8", o.getString("model")); assertEquals(7, o.getInt("sessions")); assertEquals("notice", o.getString("basis"))
        assertEquals("US", o.getString("country")); assertEquals("en", o.getString("lang"))
        assertEquals("2026-12-13", o.getString("installed_day")); assertEquals("create", o.getString("last_screen")); assertEquals("build_failed", o.getString("last_error"))
    }

    @Test fun `basis says whether the person pressed Allow or saw the notice`() {
        assertEquals("allow", JSONObject(HeartbeatPayload.build(state, facts, HeartbeatPayload.BASIS_ALLOW)).getString("basis"))
        assertEquals("notice", JSONObject(HeartbeatPayload.build(state, facts, HeartbeatPayload.BASIS_NOTICE)).getString("basis"))
    }

    @Test fun `optional parts are left out, not sent empty`() {
        val o = JSONObject(HeartbeatPayload.build(LifecycleState(installId = "x"), DeviceFacts("1", 1, 30, "M", null, null, null), HeartbeatPayload.BASIS_ALLOW))
        assertFalse(o.has("country")); assertFalse(o.has("lang")); assertFalse(o.has("installed_day"))
        assertFalse(o.has("last_screen")); assertFalse(o.has("last_error"))
    }

    @Test fun `a wrong-length country or language is dropped and the model is cut to 48`() {
        val o = JSONObject(HeartbeatPayload.build(state, facts.copy(country = "USA", lang = "e", model = "m".repeat(80)), HeartbeatPayload.BASIS_NOTICE))
        assertFalse(o.has("country")); assertFalse(o.has("lang")); assertEquals(48, o.getString("model").length)
    }

    @Test fun `the body is small`() {
        assertTrue(HeartbeatPayload.build(state, facts, HeartbeatPayload.BASIS_NOTICE).toByteArray().size < 400)
    }

    @Test fun `no account id, email, prompt or app idea can be in the heartbeat`() {
        val keys = JSONObject(HeartbeatPayload.build(state, facts, HeartbeatPayload.BASIS_NOTICE)).keys().asSequence().toSet()
        assertTrue(keys.none { it in setOf("uid", "user", "user_id", "email", "name", "prompt", "idea", "title", "project") })
    }
}
