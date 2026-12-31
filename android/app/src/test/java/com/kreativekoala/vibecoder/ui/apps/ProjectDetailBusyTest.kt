package com.kreativekoala.vibecoder.ui.apps

import android.content.Context
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.ChangeNews
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.ui.create.FakePrefs
import io.mockk.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ProjectDetailBusyTest {
    private val prefs = mutableMapOf<String, FakePrefs>()
    private val context = mockk<Context>(relaxed = true)
    private val projects = mockk<ProjectRepository>(relaxed = true)
    private val auth = mockk<AuthRepository>(relaxed = true)

    @Before fun setUp() {
        Dispatchers.setMain(StandardTestDispatcher())
        every { context.getSharedPreferences(any(), any()) } answers { prefs.getOrPut(firstArg()) { FakePrefs() } }
        every { context.getString(any<Int>()) } answers { "res:${firstArg<Int>()}" }
        every { context.getString(any<Int>(), *anyVararg()) } answers { "res:${firstArg<Int>()}" }
        every { auth.currentUser } returns AuthUser("u1", "a@b.c", "Ann", null)
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
    }

    @After fun tearDown() = Dispatchers.resetMain()

    @Test fun a_change_the_busy_server_could_not_take_is_explained_in_the_app_language() = runTest {
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(SseEvent.Error("English from the server", systemBusy = true))
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.SuggestionRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertEquals("res:${R.string.create_busy_body_free}", vm.uiState.value.errorMessage)
        assertEquals("make it blue", vm.uiState.value.tweakDraft)
    }

    @Test fun a_change_to_an_app_deleted_elsewhere_closes_the_screen_and_takes_it_off_the_list_instead_of_failing() = runTest {
        com.kreativekoala.vibecoder.data.local.GoneProjects.clear()
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(SseEvent.Error("HTTP 404: Project not found", httpStatus = 404))
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.SuggestionRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertTrue(vm.uiState.value.projectGone)
        assertNull(vm.uiState.value.errorMessage)
        assertEquals(false, vm.uiState.value.isTweaking)
        assertTrue("p1" in com.kreativekoala.vibecoder.data.local.GoneProjects)
        assertTrue("the person is told why the screen closed", com.kreativekoala.vibecoder.data.local.GoneProjects.notice.value)
        assertTrue(prefs["unsent_tweaks"]?.map.orEmpty().isEmpty())
        com.kreativekoala.vibecoder.data.local.GoneProjects.clear()
    }

    @Test fun any_other_refused_change_fails_with_our_own_sentence_not_the_http_text() = runTest {
        com.kreativekoala.vibecoder.data.local.GoneProjects.clear()
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(SseEvent.Error("HTTP 500: boom", httpStatus = 500))
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.SuggestionRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertEquals(false, vm.uiState.value.projectGone)
        assertTrue("never the raw HTTP text", vm.uiState.value.errorMessage?.startsWith("HTTP") != true)
        assertEquals(false, vm.uiState.value.isTweaking)
        assertTrue("p1" !in com.kreativekoala.vibecoder.data.local.GoneProjects)
        assertEquals(false, com.kreativekoala.vibecoder.data.local.GoneProjects.notice.value)
    }

    @Test fun opened_after_being_closed_during_a_change_shows_what_became_of_it_without_the_old_words() = runTest {
        prefs.getOrPut("unsent_tweaks") { FakePrefs() }.map.putAll(mapOf("p1" to "make it green", "sent:p1" to 5_000L))
        val notes = BuildNotes(changed = "It is green.")
        every { projects.followChange("p1", "u1", any()) } returns flowOf(ChangeNews.StillRunning, ChangeNews.Applied(notes))
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.SuggestionRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        assertNull(vm.uiState.value.tweakDraft)
        assertEquals(TweakOutcome(notes = notes), vm.uiState.value.tweakOutcome)
        assertEquals(false, vm.uiState.value.isTweaking)
        assertTrue(prefs.getValue("unsent_tweaks").map.isEmpty())
    }

    @Test fun opening_the_preview_reads_the_version_count_again_so_the_chip_matches_the_history() = runTest {
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready", previewUrl = "https://preview/x")
        var history = emptyList<com.kreativekoala.vibecoder.data.model.AppVersion>() // opened right after the first build: no repo yet
        coEvery { projects.getVersions("p1") } answers { history }
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.SuggestionRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        assertEquals(0, vm.uiState.value.versionNumber)
        history = listOf(com.kreativekoala.vibecoder.data.model.AppVersion("a1"))
        vm.loadPreview(); advanceUntilIdle()
        assertTrue(vm.uiState.value.showPreview)
        assertEquals(1, vm.uiState.value.versionNumber)
        vm.showVersionHistory(); advanceUntilIdle()
        assertEquals(vm.uiState.value.versions.size, vm.uiState.value.versionNumber)
    }

    @Test fun words_left_after_a_known_failure_are_still_offered_and_nothing_is_asked() = runTest {
        prefs.getOrPut("unsent_tweaks") { FakePrefs() }.map["p1"] = "make it green"
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.SuggestionRepository>(relaxed = true), mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        assertEquals("make it green", vm.uiState.value.tweakDraft)
        verify(exactly = 0) { projects.followChange(any(), any(), any()) }
    }
}
