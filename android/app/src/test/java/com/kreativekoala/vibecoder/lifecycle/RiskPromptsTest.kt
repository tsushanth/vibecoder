package com.kreativekoala.vibecoder.lifecycle

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PromptPolicyTest {
    private val day = 86_400_000L
    private val t0 = 100 * day

    private fun policy(store: JsonStore = InMemoryJsonStore()) = PromptPolicy(store)

    @Test fun `only the listed moments may be asked`() {
        val p = policy()
        assertFalse(p.tryAsk("settings_feedback", t0)); assertFalse(p.tryAsk("", t0)); assertFalse(p.tryAsk("BUILD_FAILED", t0))
        for (m in Moment.ALL) assertTrue(m, policy().tryAsk(m, t0))
    }

    @Test fun `one question per app launch`() {
        val p = policy()
        assertTrue(p.tryAsk(Moment.BUILD_FAILED, t0))
        assertFalse(p.tryAsk(Moment.PUBLISH_FAILED, t0 + 10 * day))
    }

    @Test fun `at least 3 days between questions across launches`() {
        val store = InMemoryJsonStore()
        assertTrue(policy(store).tryAsk(Moment.BUILD_FAILED, t0))
        assertFalse(policy(store).tryAsk(Moment.PUBLISH_FAILED, t0 + 2 * day))
        assertTrue(policy(store).tryAsk(Moment.PUBLISH_FAILED, t0 + 3 * day))
    }

    @Test fun `Not now is quiet for 14 days`() {
        val store = InMemoryJsonStore()
        val a = policy(store); assertTrue(a.tryAsk(Moment.BUILD_FAILED, t0)); a.onDismissed(t0)
        assertFalse(policy(store).tryAsk(Moment.PUBLISH_FAILED, t0 + 13 * day))
        assertTrue(policy(store).tryAsk(Moment.PUBLISH_FAILED, t0 + 14 * day))
    }

    @Test fun `Don't ask again is final`() {
        val store = InMemoryJsonStore()
        val a = policy(store); assertTrue(a.tryAsk(Moment.BUILD_FAILED, t0)); a.onNever()
        for (i in 1..5) assertFalse(policy(store).tryAsk(Moment.RETURN, t0 + i * 100 * day))
    }

    @Test fun `each moment at most twice and six questions in all`() {
        val store = InMemoryJsonStore()
        var t = t0; var asked = 0
        repeat(2) { assertTrue(policy(store).tryAsk(Moment.BUILD_FAILED, t)); t += 4 * day; asked++ }
        assertFalse("third time for the same moment", policy(store).tryAsk(Moment.BUILD_FAILED, t))
        for (m in listOf(Moment.BUILD_SLOW, Moment.PREVIEW_FAILED, Moment.PUBLISH_FAILED, Moment.RETURN)) {
            repeat(2) { if (policy(store).tryAsk(m, t)) asked++; t += 4 * day }
        }
        assertEquals(6, asked)
        assertFalse(policy(store).tryAsk(Moment.RETURN, t + 100 * day))
    }

    @Test fun `a refused request does not use up a launch or a count`() {
        val store = InMemoryJsonStore()
        val p = policy(store)
        assertFalse(p.tryAsk("nope", t0))
        assertTrue(p.tryAsk(Moment.BUILD_FAILED, t0))
        assertEquals(1, p.snapshot().total)
    }

    @Test fun `unsent bodies wait, at most 5 and at most a week`() {
        val p = policy()
        repeat(7) { p.enqueue("b$it", t0 + it) }
        assertEquals(listOf("b2", "b3", "b4", "b5", "b6"), p.snapshot().pending.map { it.body })
        val left = p.takePending(t0 + 6 * day + 1000) // b2..b6 are all under a week old
        assertEquals(5, left.size); assertTrue(p.snapshot().pending.isEmpty())
        p.enqueue("old", t0)
        assertTrue("older than a week is dropped", p.takePending(t0 + 8 * day).isEmpty())
    }

    @Test fun `wipe forgets counters, the never choice and anything waiting`() {
        val store = InMemoryJsonStore()
        val p = policy(store); p.tryAsk(Moment.BUILD_FAILED, t0); p.onNever(); p.enqueue("x", t0)
        p.wipe()
        assertNull(store.load())
        assertEquals(PromptState(), p.snapshot())
        assertTrue("a new launch may ask again", policy(store).tryAsk(Moment.BUILD_FAILED, t0 + 100 * day))
    }

    @Test fun `a damaged file starts clean`() {
        assertTrue(policy(InMemoryJsonStore("[oops")).tryAsk(Moment.RETURN, t0))
    }

    @Test fun `a return question queued before sign-in but never displayed uses up nothing`() {
        val store = InMemoryJsonStore()
        // Launch 1: 14+ days away, the check-in is queued at launch, but the person never gets past sign-in, so it never shows.
        val first = policy(store)
        assertTrue(first.canAsk(Moment.RETURN, t0))
        assertEquals(PromptState(), first.snapshot())
        assertNull("nothing written to disk", store.text)
        // The same launch may still show it later (e.g. after sign-in): queuing did not take the launch's one question.
        assertTrue(first.canAsk(Moment.RETURN, t0))
        // Launch 2, the next day: the question is still available (no 3-day gap, no per-moment count used).
        val second = policy(store)
        assertTrue(second.canAsk(Moment.RETURN, t0 + day))
        // Now it is really displayed: counted once.
        assertTrue(second.markShown(Moment.RETURN, t0 + day))
        assertEquals(1, second.snapshot().total)
        assertEquals(1, second.snapshot().perTrigger[Moment.RETURN])
        assertFalse("one per launch", second.markShown(Moment.RETURN, t0 + day))
        assertFalse("one per launch", second.canAsk(Moment.BUILD_FAILED, t0 + day))
        assertEquals(1, policy(store).snapshot().total)
        assertFalse("3-day gap applies from the display", policy(store).canAsk(Moment.BUILD_FAILED, t0 + 2 * day))
    }
}

class SignalPayloadTest {
    private val spec = PromptSpecs.of(Moment.BUILD_FAILED)!!

    private fun answer(chip: String = "broke", note: String? = null, days: Long? = null, screen: String? = "create", error: String? = "build_failed") =
        SignalPayload.answer(spec, chip, note, "3f0c8a52-6a0e-4c86-8f43-0d7f6f7f2a11", screen, error, "2.7.16", 34, "en-US", days)

    @Test fun `every failure moment is a friction question, the return one is a return question`() {
        for (m in Moment.FAILURES) { assertEquals("friction", PromptSpecs.of(m)!!.family); assertEquals(PromptSpecs.FAILURE_CHIPS, PromptSpecs.of(m)!!.chips) }
        assertEquals("return", PromptSpecs.of(Moment.RETURN)!!.family); assertEquals(PromptSpecs.RETURN_CHIPS, PromptSpecs.of(Moment.RETURN)!!.chips)
        assertNull(PromptSpecs.of("anything_else"))
    }

    @Test fun `answer has the server's wire shape`() {
        val o = JSONObject(answer(note = "  it hung at 90%  ")!!)
        assertEquals("vibebuild", o.getString("app")); assertEquals("answer", o.getString("type"))
        assertEquals("friction", o.getString("form")); assertEquals(Moment.BUILD_FAILED, o.getString("trigger"))
        assertEquals("broke", o.getJSONArray("answer").getString(0)); assertEquals(1, o.getJSONArray("answer").length())
        assertEquals("it hung at 90%", o.getString("note")); assertEquals("3f0c8a52-6a0e-4c86-8f43-0d7f6f7f2a11", o.getString("sig_id"))
        assertEquals("create", o.getJSONObject("ctx").getString("screen")); assertEquals("build_failed", o.getJSONObject("ctx").getString("error"))
        assertEquals("2.7.16", o.getString("app_version")); assertEquals(34, o.getInt("os_sdk")); assertEquals("en-US", o.getString("locale"))
    }

    @Test fun `only the keys the server reads can be sent`() {
        val allowed = setOf("app", "type", "form", "trigger", "answer", "note", "sig_id", "ctx", "app_version", "os_sdk", "locale", "days_bucket")
        val keys = JSONObject(answer(note = "x", days = 20)!!).keys().asSequence().toSet()
        assertTrue("unexpected: ${keys - allowed}", allowed.containsAll(keys))
    }

    @Test fun `a chip that is not one of the question's answers sends nothing`() {
        assertNull(answer(chip = "not_working")) // a return-question answer on a failure question
        assertNull(answer(chip = "free text typed in the chip"))
        assertNull(answer(chip = ""))
    }

    @Test fun `a blank note is left out and a long one is cut to 500`() {
        assertFalse(JSONObject(answer(note = "   ")!!).has("note"))
        assertEquals(500, JSONObject(answer(note = "n".repeat(900))!!).getString("note").length)
    }

    @Test fun `context only carries fixed ids`() {
        val o = JSONObject(answer(screen = "My Secret Idea", error = "a@b.com")!!)
        assertFalse(o.has("ctx"))
    }

    @Test fun `days away is sent as a coarse bucket`() {
        assertEquals("14-29", JSONObject(answer(days = 20)!!).getString("days_bucket"))
        assertEquals("30-89", JSONObject(answer(days = 30)!!).getString("days_bucket"))
        assertEquals("90+", JSONObject(answer(days = 400)!!).getString("days_bucket"))
        assertFalse(JSONObject(answer()!!).has("days_bucket"))
    }

    @Test fun `answers stay under the server's 4 KB limit`() {
        assertTrue(answer(note = "n".repeat(500))!!.toByteArray().size < LifecycleSender.MAX_BODY_BYTES)
    }

    @Test fun `counter events carry no id and no text`() {
        val o = JSONObject(SignalPayload.event(spec, "shown"))
        assertEquals(setOf("app", "type", "form", "trigger", "event", "n"), o.keys().asSequence().toSet())
        assertEquals("event", o.getString("type")); assertEquals("shown", o.getString("event")); assertEquals(1, o.getInt("n"))
    }
}

class RiskPromptsInertTest {
    @Test fun `with the feature off a moment touches nothing and shows nothing`() {
        // The reporter was never initialised and has no consent: enabled is false. A strict mock context fails the test on any call.
        val strict = io.mockk.mockk<android.content.Context>()
        assertFalse(LifecycleReporter.enabled); assertFalse(LifecycleReporter.featureOn)
        for (m in Moment.ALL) RiskPrompts.onMoment(strict, m, 20)
        assertNull(RiskPrompts.pending.value)
        assertNull(LifecycleReporter.installId()); assertNull(LifecycleReporter.onSessionStart())
        LifecycleReporter.onScreen("create"); LifecycleReporter.onError(Moment.BUILD_FAILED) // no-ops, must not throw
        assertNotNull(Moment.ALL)
    }
}
