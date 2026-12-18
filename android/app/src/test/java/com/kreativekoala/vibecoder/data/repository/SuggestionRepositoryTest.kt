package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.ProjectSuggestionSettings
import com.kreativekoala.vibecoder.data.model.SuggestionOpened
import com.kreativekoala.vibecoder.data.model.SuggestionSaved
import com.kreativekoala.vibecoder.data.model.SuggestionSettings
import com.kreativekoala.vibecoder.data.remote.SuggestionApi
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Response
import java.io.IOException

class SuggestionRepositoryTest {
    private val api = mockk<SuggestionApi>(relaxed = true)
    private val repo = SuggestionRepository(api)
    private val pid = "123e4567-e89b-12d3-a456-426614174000"
    private val token = "eyJ2IjoxLCJzIjoicHJvaiJ9.abcdefghijklmnopqrstuvwxyz-_0123456789"

    @Test fun the_account_switch_is_unknown_until_the_server_has_the_setting() = runTest {
        coEvery { api.getSettings() } returns SuggestionSettings(enabled = true, available = false)
        assertNull(repo.account())
        coEvery { api.getSettings() } returns SuggestionSettings(enabled = false, available = true)
        assertEquals(false, repo.account())
        coEvery { api.getSettings() } returns SuggestionSettings(enabled = null, available = true)
        assertEquals(true, repo.account()) // no value means the default, on
    }

    @Test fun a_failed_read_is_unknown_not_an_error() = runTest {
        coEvery { api.getSettings() } throws IOException("offline")
        assertNull(repo.account())
        coEvery { api.getProject(pid) } throws IOException("offline")
        assertNull(repo.project(pid))
    }

    @Test fun an_app_switch_carries_whether_the_account_switch_overrides_it() = runTest {
        coEvery { api.getProject(pid) } returns ProjectSuggestionSettings(enabled = true, accountEnabled = false, available = true)
        assertEquals(ProjectSwitch(enabled = true, accountEnabled = false), repo.project(pid))
    }

    @Test fun an_id_that_is_not_an_app_id_never_reaches_the_server() = runTest {
        assertNull(repo.project("../settings"))
        assertNull(repo.saveProject("../settings", false))
        coVerify(exactly = 0) { api.getProject(any()) }
        coVerify(exactly = 0) { api.putProject(any(), any()) }
    }

    @Test fun a_save_is_only_counted_when_the_server_says_so() = runTest {
        coEvery { api.putSettings(any()) } returns SuggestionSaved(success = true, enabled = false)
        assertEquals(false, repo.saveAccount(false))
        coEvery { api.putSettings(any()) } returns SuggestionSaved(success = false)
        assertNull(repo.saveAccount(false))
        coEvery { api.putProject(pid, any()) } throws IOException("offline")
        assertNull(repo.saveProject(pid, false))
    }

    @Test fun stop_needs_a_well_formed_token_and_a_success_answer() = runTest {
        assertFalse(repo.stop(SuggestionStop.ALL, "short"))
        assertFalse(repo.stop(SuggestionStop.ALL, "has spaces and is long enough to pass the length check"))
        coVerify(exactly = 0) { api.stopAll(any(), any()) }
        coEvery { api.stopProject(token, any()) } returns Response.success(Unit)
        assertTrue(repo.stop(SuggestionStop.THIS_APP, token))
        coEvery { api.stopAll(token, any()) } returns Response.error(400, "x".toResponseBody())
        assertFalse(repo.stop(SuggestionStop.ALL, token))
        coEvery { api.stopAll(token, any()) } throws IOException("offline")
        assertFalse(repo.stop(SuggestionStop.ALL, token))
    }

    @Test fun each_stop_uses_its_own_endpoint() = runTest {
        coEvery { api.stopProject(any(), any()) } returns Response.success(Unit)
        coEvery { api.stopAll(any(), any()) } returns Response.success(Unit)
        repo.stop(SuggestionStop.THIS_APP, token)
        coVerify(exactly = 1) { api.stopProject(token, "push") }
        coVerify(exactly = 0) { api.stopAll(any(), any()) }
    }

    @Test fun the_ideas_of_a_tap_are_only_known_ids_at_most_three_without_repeats() = runTest {
        coEvery { api.opened(any()) } returns SuggestionOpened(true, true, listOf("dark_mode", "nope", "dark_mode", "search", "chart", "share"))
        assertEquals(listOf("dark_mode", "search", "chart"), repo.opened(token))
    }

    @Test fun a_tap_that_fails_or_has_a_bad_token_gives_no_ideas() = runTest {
        coEvery { api.opened(any()) } throws IOException("offline")
        assertEquals(emptyList<String>(), repo.opened(token))
        assertEquals(emptyList<String>(), repo.opened("bad"))
        coEvery { api.opened(any()) } returns SuggestionOpened(true, false, null)
        assertEquals(emptyList<String>(), repo.opened(token))
    }
}
