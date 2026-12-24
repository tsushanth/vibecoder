package com.kreativekoala.vibecoder.lifecycle

import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.lifecycle.chipRes
import com.kreativekoala.vibecoder.ui.lifecycle.questionRes
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The exit question ("why are you leaving?"): the Send feedback row and the question after account deletion. */
class ExitPromptsTest {
    private val day = 86_400_000L
    private val t0 = 100 * day

    @Test fun `exit triggers are exit questions with their own answers`() {
        val s = PromptSpecs.of(Moment.SETTINGS_FEEDBACK)!!
        assertEquals("exit", s.family); assertTrue(s.isExit); assertEquals(PromptSpecs.EXIT_SETTINGS_CHIPS, s.chips)
        val d = PromptSpecs.of(Moment.DELETE_ACCOUNT)!!
        assertEquals("exit", d.family); assertTrue(d.isExit); assertEquals(PromptSpecs.EXIT_DELETE_CHIPS, d.chips)
        assertEquals(setOf("settings_feedback", "delete_account"), Moment.EXIT)
        for (m in Moment.ALL) assertFalse(m, PromptSpecs.of(m)!!.isExit)
        // The automatic return question stays the only return question.
        assertTrue(Moment.EXIT.intersect(Moment.ALL).isEmpty())
        assertTrue(s.chips.last() == "other" && d.chips.last() == "other")
    }

    @Test fun `the Send feedback row asks every time, even after Don't ask again`() {
        val p = PromptPolicy(InMemoryJsonStore())
        repeat(5) { assertTrue(p.canAskExit(Moment.SETTINGS_FEEDBACK)); assertTrue(p.markExitShown(Moment.SETTINGS_FEEDBACK)) }
        p.onNever()
        assertTrue(p.canAskExit(Moment.SETTINGS_FEEDBACK))
    }

    @Test fun `the question after deletion is asked once and stops after Don't ask again`() {
        val p = PromptPolicy(InMemoryJsonStore())
        assertTrue(p.canAskExit(Moment.DELETE_ACCOUNT))
        p.markExitShown(Moment.DELETE_ACCOUNT)
        assertFalse(p.canAskExit(Moment.DELETE_ACCOUNT))
        val q = PromptPolicy(InMemoryJsonStore())
        q.onNever()
        assertFalse(q.canAskExit(Moment.DELETE_ACCOUNT))
    }

    @Test fun `exit questions are not paced by, and do not pace, the automatic questions`() {
        val store = InMemoryJsonStore()
        val p = PromptPolicy(store)
        assertTrue(p.tryAsk(Moment.BUILD_FAILED, t0)) // uses up this launch
        assertTrue(p.canAskExit(Moment.DELETE_ACCOUNT))
        val q = PromptPolicy(store)
        q.markExitShown(Moment.SETTINGS_FEEDBACK)
        val s = q.snapshot()
        assertEquals(1, s.total); assertEquals(1, s.exitShown[Moment.SETTINGS_FEEDBACK])
        assertTrue(PromptPolicy(store).tryAsk(Moment.PUBLISH_FAILED, t0 + 3 * day)) // the exit showing did not restart the gap
        assertFalse(p.canAskExit("return_after_inactivity")); assertFalse(p.markExitShown(Moment.BUILD_FAILED))
    }

    @Test fun `exit counts survive a restart`() {
        val store = InMemoryJsonStore()
        PromptPolicy(store).markExitShown(Moment.DELETE_ACCOUNT)
        assertFalse(PromptPolicy(store).canAskExit(Moment.DELETE_ACCOUNT))
    }

    @Test fun `an exit answer carries no install id, context or days bucket`() {
        val body = SignalPayload.answer(
            PromptSpecs.of(Moment.DELETE_ACCOUNT)!!, "privacy", "  bye ", "3f0c8a52-6a0e-4c86-8f43-0d7f6f7f2a11", "account", "build_failed",
            "2.8.5", 34, "en-US", 40,
        )!!
        val o = JSONObject(body)
        assertEquals(setOf("app", "type", "form", "trigger", "answer", "note", "app_version", "os_sdk", "locale"), o.keys().asSequence().toSet())
        assertEquals("vibebuild", o.getString("app")); assertEquals("exit", o.getString("form")); assertEquals("delete_account", o.getString("trigger"))
        assertEquals("privacy", o.getJSONArray("answer").getString(0)); assertEquals("bye", o.getString("note"))
        assertNull(SignalPayload.answer(PromptSpecs.of(Moment.SETTINGS_FEEDBACK)!!, "privacy", null, null, null, null, "2.8.5", 34, "en", null))
    }

    @Test fun `every exit question and answer has its own text`() {
        assertEquals(R.string.lc_q_exit_settings, questionRes(Moment.SETTINGS_FEEDBACK))
        assertEquals(R.string.lc_q_exit_delete, questionRes(Moment.DELETE_ACCOUNT))
        val all = (PromptSpecs.FAILURE_CHIPS + PromptSpecs.RETURN_CHIPS + PromptSpecs.EXIT_SETTINGS_CHIPS + PromptSpecs.EXIT_DELETE_CHIPS).distinct()
        for (c in all) if (c != "other") assertNotEquals(c, R.string.lc_o_other, chipRes(c))
        assertEquals(all.size, all.map { chipRes(it) }.toSet().size)
    }

    @Test fun `with the feature off the exit triggers show nothing (the row falls back to email)`() {
        val strict = io.mockk.mockk<android.content.Context>()
        assertFalse(LifecycleReporter.featureOn)
        for (m in Moment.EXIT) assertFalse(RiskPrompts.onExit(strict, m))
        assertNull(RiskPrompts.pending.value)
    }
}
