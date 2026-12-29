package com.kreativekoala.vibecoder.ui.browse

import android.content.Context
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/** Explore and the app preview say what happened when there is nothing to show (owner rule 2026-12-29). */
@OptIn(ExperimentalCoroutinesApi::class)
class BrowseTapFeedbackTest {
    private val context = mockk<Context>(relaxed = true)
    private val projects = mockk<ProjectRepository>(relaxed = true)
    private val auth = mockk<AuthRepository>(relaxed = true)

    @Before fun setUp() {
        Dispatchers.setMain(StandardTestDispatcher())
        every { context.getString(any<Int>()) } answers { "res:${firstArg<Int>()}" }
        every { context.getString(any<Int>(), *anyVararg()) } answers { "res:${firstArg<Int>()}" }
        every { auth.currentUser } returns AuthUser("u1", "a@b.c", "Ann", null)
    }

    @After fun tearDown() = Dispatchers.resetMain()

    @Test fun a_refresh_the_person_asked_for_that_fails_is_said_once() = runTest {
        coEvery { projects.browseProjects(any(), any(), any()) } throws IOException("offline")
        val vm = BrowseViewModel(context, projects, auth)
        advanceUntilIdle()
        // the first load falls back to the examples quietly, as before
        assertFalse(vm.uiState.value.refreshFailed)
        assertTrue(vm.uiState.value.projects.isNotEmpty())

        vm.loadProjects(userAsked = true); advanceUntilIdle()
        assertTrue(vm.uiState.value.refreshFailed)
        assertFalse(vm.uiState.value.isRefreshing)
        vm.refreshFailureShown()
        assertFalse(vm.uiState.value.refreshFailed)
    }

    @Test fun a_sort_change_that_fails_is_said_too() = runTest {
        coEvery { projects.browseProjects(any(), any(), any()) } throws IOException("offline")
        val vm = BrowseViewModel(context, projects, auth)
        advanceUntilIdle()
        vm.changeSortOption(SortOption.POPULAR); advanceUntilIdle()
        assertTrue(vm.uiState.value.refreshFailed)
    }

    @Test fun an_app_the_server_no_longer_has_ends_the_load_so_the_preview_says_it_is_gone() = runTest {
        coEvery { projects.getProject("sample-todo") } returns null
        val vm = ProjectPreviewViewModel(context, projects, auth)
        vm.loadProject("sample-todo"); advanceUntilIdle()
        assertNull(vm.uiState.value.project)
        assertNull(vm.uiState.value.errorMessage)
        assertTrue(vm.uiState.value.loadFinished)
        assertFalse(vm.uiState.value.isLoading)
    }

    @Test fun a_failure_without_a_message_still_shows_one() = runTest {
        coEvery { projects.getProject("p1") } throws IOException()
        val vm = ProjectPreviewViewModel(context, projects, auth)
        vm.loadProject("p1"); advanceUntilIdle()
        assertEquals("res:${R.string.tap_project_load_failed}", vm.uiState.value.errorMessage)
    }

    @Test fun remix_after_the_session_ended_says_sign_in() = runTest {
        coEvery { projects.getProject("p1") } returns com.kreativekoala.vibecoder.data.model.Project(id = "p1", title = "T", creatorId = "someone")
        val vm = ProjectPreviewViewModel(context, projects, auth)
        vm.loadProject("p1"); advanceUntilIdle()
        every { auth.currentUser } returns null
        vm.forkProject(); advanceUntilIdle()
        assertEquals("res:${R.string.err_sign_in_changes}", vm.uiState.value.errorMessage)
        coVerify(exactly = 0) { projects.forkProject(any(), any(), any(), any()) }
    }
}
