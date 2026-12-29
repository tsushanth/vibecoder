package com.kreativekoala.vibecoder.ui.apps

import android.content.Context
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.ui.create.FakePrefs
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException

/** The project page never stays blank or silent: a load with no app says why, and taps that need the account say so. */
@OptIn(ExperimentalCoroutinesApi::class)
class ProjectDetailLoadProblemTest {
    private val prefs = mutableMapOf<String, FakePrefs>()
    private val context = mockk<Context>(relaxed = true)
    private val projects = mockk<ProjectRepository>(relaxed = true)
    private val auth = mockk<AuthRepository>(relaxed = true)
    private val deploy = mockk<DeployRepository>(relaxed = true)

    @Before fun setUp() {
        Dispatchers.setMain(StandardTestDispatcher())
        every { context.getSharedPreferences(any(), any()) } answers { prefs.getOrPut(firstArg()) { FakePrefs() } }
        every { context.getString(any<Int>()) } answers { "res:${firstArg<Int>()}" }
        every { context.getString(any<Int>(), *anyVararg()) } answers { "res:${firstArg<Int>()}" }
        every { auth.currentUser } returns AuthUser("u1", "a@b.c", "Ann", null)
    }

    @After fun tearDown() = Dispatchers.resetMain()

    private fun vm() = ProjectDetailViewModel(context, projects, auth, deploy, mockk(relaxed = true), mockk(relaxed = true))

    @Test fun an_answer_with_no_app_says_it_is_gone_instead_of_a_blank_page() = runTest {
        coEvery { projects.getProject("p1") } returns null
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        assertNull(vm.uiState.value.project)
        assertEquals(ProjectLoadProblem.MISSING, vm.uiState.value.loadProblem)
        assertFalse(vm.uiState.value.isLoading)
    }

    @Test fun a_deleted_app_answering_404_is_gone_too() = runTest {
        coEvery { projects.getProject("p1") } throws HttpException(Response.error<Any>(404, "{}".toResponseBody()))
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        assertEquals(ProjectLoadProblem.MISSING, vm.uiState.value.loadProblem)
        assertNull(vm.uiState.value.errorMessage)
    }

    @Test fun offline_offers_retry_and_retry_that_works_shows_the_app() = runTest {
        coEvery { projects.getProject("p1") } throws IOException("offline")
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        assertEquals(ProjectLoadProblem.FAILED, vm.uiState.value.loadProblem)
        assertFalse(vm.uiState.value.isLoading)

        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
        vm.loadProject("p1"); advanceUntilIdle()
        assertNull(vm.uiState.value.loadProblem)
        assertEquals("p1", vm.uiState.value.project?.id)
    }

    @Test fun a_failed_reload_with_the_app_on_screen_keeps_it_and_says_so() = runTest {
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        coEvery { projects.getProject("p1") } throws IOException("")
        vm.loadProject("p1"); advanceUntilIdle()
        assertEquals("p1", vm.uiState.value.project?.id)
        assertEquals("res:${R.string.tap_project_load_failed}", vm.uiState.value.errorMessage)
    }

    @Test fun publish_after_the_session_ended_says_sign_in_and_closes_the_dialog() = runTest {
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        vm.showDeployDialog()
        every { auth.currentUser } returns null
        vm.deployProject("my-app"); advanceUntilIdle()
        assertEquals("res:${R.string.err_sign_in_changes}", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.showDeployDialog)
        coVerify(exactly = 0) { deploy.deploy(any(), any(), any(), any()) }
    }

    @Test fun preview_that_needs_a_new_link_after_the_session_ended_says_sign_in() = runTest {
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        every { auth.currentUser } returns null
        vm.loadPreview(); advanceUntilIdle()
        assertEquals("res:${R.string.err_sign_in_changes}", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isLoadingPreview)
    }

    @Test fun version_history_with_no_app_does_not_open_a_sheet_that_spins_forever() = runTest {
        val vm = vm()
        vm.showVersionHistory()
        assertFalse(vm.uiState.value.showVersionHistory)
        assertFalse(vm.uiState.value.isLoadingVersions)
    }
}
