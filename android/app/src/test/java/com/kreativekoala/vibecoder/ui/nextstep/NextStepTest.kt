package com.kreativekoala.vibecoder.ui.nextstep

import com.kreativekoala.vibecoder.ui.browse.ProjectCategory
import com.kreativekoala.vibecoder.ui.browse.classifyText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class NextStepTest {
    private val valid = Regex("^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$") // what the server accepts (backend/routes/deploy.routes.js)

    @Test fun slugKeepsAsciiWordsOnly() {
        assertEquals("my-pomodoro-timer", NextStepSubdomain.slug("My Pomodoro Timer!"))
        assertEquals("caf-menu", NextStepSubdomain.slug("Café menu"))
        assertEquals("", NextStepSubdomain.slug("Игра в слова"))
        assertEquals("", NextStepSubdomain.slug("   "))
        assertTrue(NextStepSubdomain.slug("a ".repeat(40)).length <= 24)
    }

    @Test fun slugIsAtMostFourWordsAndNeverEndsWithAHyphen() {
        assertEquals("one-two-three-four", NextStepSubdomain.slug("one two three four five six"))
        assertFalse(NextStepSubdomain.slug("abcdefghijklmnopqrstuvwx yz").endsWith("-"))
    }

    @Test fun candidateIsAlwaysAValidName() {
        val random = Random(7)
        val texts = listOf("", "Игра", "日本語のアプリ", "Quiz game for kids", "!!!", "x", "A very long title with many many words in it that goes on and on")
        for (t in texts) repeat(50) {
            val c = NextStepSubdomain.candidate(t, random)
            assertTrue("invalid: $c", valid.matches(c))
            assertTrue(c.length in 3..29)
        }
    }

    @Test fun candidatesDifferBetweenCalls() {
        val random = Random(1)
        val names = (1..30).map { NextStepSubdomain.candidate("quiz game", random) }.toSet()
        assertTrue(names.size > 25)
    }

    @Test fun reminderIsDueOnceTheDayAfterAndOnlyWhileNothingWasTweaked() {
        val h = 60L * 60 * 1000
        val first = 1_000_000_000L
        assertFalse("too early", TweakReminderPolicy.due(first, tweaked = false, done = false, nowMs = first + 19 * h))
        assertTrue("next day", TweakReminderPolicy.due(first, tweaked = false, done = false, nowMs = first + 20 * h))
        assertTrue(TweakReminderPolicy.due(first, tweaked = false, done = false, nowMs = first + 5 * 24 * h))
        assertFalse("too late", TweakReminderPolicy.due(first, tweaked = false, done = false, nowMs = first + 15 * 24 * h))
        assertFalse("already tweaked", TweakReminderPolicy.due(first, tweaked = true, done = false, nowMs = first + 30 * h))
        assertFalse("already shown", TweakReminderPolicy.due(first, tweaked = false, done = true, nowMs = first + 30 * h))
        assertFalse("never recorded", TweakReminderPolicy.due(0L, tweaked = false, done = false, nowMs = first + 30 * h))
    }

    @Test fun everyCategoryHasThreeDistinctIdeas() {
        for (c in listOf(ProjectCategory.GAMES, ProjectCategory.TOOLS, ProjectCategory.SITES, ProjectCategory.TRACKERS)) {
            val ideas = NextStep.tweakIdeas(c)
            assertEquals(3, ideas.size)
            assertEquals(3, ideas.toSet().size)
        }
        assertEquals(NextStep.tweakIdeas(ProjectCategory.TOOLS), NextStep.tweakIdeas(ProjectCategory.ALL))
    }

    @Test fun categoryWireNamesMatchTheServerList() {
        assertEquals("games", NextStep.wire(ProjectCategory.GAMES))
        assertEquals("trackers", NextStep.wire(ProjectCategory.TRACKERS))
        assertEquals("sites", NextStep.wire(ProjectCategory.SITES))
        assertEquals("tools", NextStep.wire(ProjectCategory.TOOLS))
        assertEquals("tools", NextStep.wire(ProjectCategory.ALL))
    }

    @Test fun promptsAreClassifiedLikeBrowse() {
        assertEquals(ProjectCategory.GAMES, classifyText("Build a quiz game with a timer"))
        assertEquals(ProjectCategory.TRACKERS, classifyText("A habit tracker with streaks"))
        assertEquals(ProjectCategory.SITES, classifyText("A portfolio website for my photography"))
        assertEquals(ProjectCategory.TOOLS, classifyText("A tip calculator"))
    }

    @Test
    fun `planned publish name is the same for the same project every time it is drawn`() {
        val id = "3f2b6c1e-9a4d-4c3b-8e7f-1234567890ab"
        val first = NextStepSubdomain.forProject("A 6-slide pitch for my bakery", id)
        repeat(20) { assertEquals(first, NextStepSubdomain.forProject("A 6-slide pitch for my bakery", id)) }
        assertTrue(first.startsWith("a-6-slide-pitch-"))
        assertTrue(Regex("^[a-z0-9][a-z0-9-]{1,27}[a-z0-9]$").matches(first))
    }

    @Test
    fun `planned publish name differs between projects and is random before there is a project`() {
        val names = (1..50).map { NextStepSubdomain.forProject("timer", "00000000-0000-4000-8000-0000000000%02d".format(it)) }.toSet()
        assertTrue(names.size > 40)
        val noId = NextStepSubdomain.forProject("timer", null)
        assertTrue(noId.startsWith("timer-") && noId.length == "timer-".length + 4)
    }
}
