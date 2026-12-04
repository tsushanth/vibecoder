package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.local.SentChange
import com.kreativekoala.vibecoder.data.model.AppVersion
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.ChangeStatus
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant

@OptIn(ExperimentalCoroutinesApi::class)
class ChangeFollowTest {
    private val sentAt = Instant.parse("2026-12-04T12:17:00Z").toEpochMilli()
    private val change = SentChange("Make the Plus button green", sentAt)
    private fun version(message: String, date: String = "2026-12-04T12:17:25Z") = AppVersion(sha = message, message = message, date = date)

    private suspend fun TestScope.follow(
        age: Long = 4_000L,
        history: List<AppVersion>? = emptyList(),
        status: suspend (Int) -> ChangeStatus?
    ): List<ChangeNews> {
        var asked = 0
        return ChangeFollow.follow(change, status = { status(asked++) }, versions = { history }, now = { sentAt + age + currentTime }).toList()
    }

    @Test fun a_change_still_running_is_said_once_then_its_notes_arrive() = runTest {
        val notes = BuildNotes(changed = "The button is green.", next = "Add a sound.")
        val news = follow { n -> if (n < 3) ChangeStatus(state = "running") else ChangeStatus(state = "applied", notes = notes) }
        assertEquals(listOf(ChangeNews.StillRunning, ChangeNews.Applied(notes)), news)
    }

    @Test fun unchanged_and_answered_are_told_as_such() = runTest {
        assertEquals(listOf(ChangeNews.Applied(BuildNotes(unchanged = true))), follow { ChangeStatus(state = "unchanged") })
        assertEquals(listOf(ChangeNews.Answered("Press Publish.")), follow { ChangeStatus(state = "answered", reply = "Press Publish.") })
        assertEquals(listOf(ChangeNews.Applied(null)), follow { ChangeStatus(state = "applied") })
    }

    @Test fun a_server_that_no_longer_knows_is_checked_against_the_version_history() = runTest {
        val landed = listOf(version("Tweak: Make the Plus button green"), version("Initial commit"))
        assertEquals(listOf(ChangeNews.Applied(null)), follow(history = landed) { ChangeStatus(state = "unknown") })
        assertEquals(listOf(ChangeNews.Applied(null)), follow(history = landed) { throw IOException("404") })
        assertEquals(listOf(ChangeNews.Applied(null)), follow(history = landed) { ChangeStatus(state = "failed") })
    }

    @Test fun nothing_in_the_history_means_waiting_while_recent_and_failed_once_old() = runTest {
        val news = follow(age = 4_000L) { ChangeStatus(state = "unknown") }
        assertEquals(listOf(ChangeNews.StillRunning, ChangeNews.Failed), news)
        assertTrue(currentTime >= ChangeFollow.LOST_MS - 4_000L)
    }

    @Test fun offline_claims_nothing() = runTest {
        assertEquals(listOf(ChangeNews.Unconfirmed), follow(age = ChangeFollow.LOST_MS, history = null) { throw IOException("offline") })
    }

    @Test fun a_failed_change_with_no_version_is_failed_at_once() = runTest {
        assertEquals(listOf(ChangeNews.Failed), follow { ChangeStatus(state = "failed") })
    }

    @Test fun only_a_version_made_by_these_words_after_they_were_sent_counts() {
        assertTrue(ChangeFollow.landed(listOf(version("Tweak: Make the Plus button green")), change))
        assertFalse(ChangeFollow.landed(listOf(version("Tweak: Make the Plus button green", "2026-12-04T11:00:00Z")), change))
        assertFalse(ChangeFollow.landed(listOf(version("Tweak: Make the Reset button green")), change))
        assertFalse(ChangeFollow.landed(listOf(version("Make the Plus button green")), change))
        assertFalse(ChangeFollow.landed(listOf(version("Tweak: Make the Plus button green", "not a date")), change))
    }
}
