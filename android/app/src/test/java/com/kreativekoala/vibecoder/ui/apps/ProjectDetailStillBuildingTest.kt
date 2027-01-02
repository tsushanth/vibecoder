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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

/**
 * Preview or Publish on an app that is still being built (29 Dec, 1 Jan: opened from My Apps during the build) is not a failure: the
 * screen says it is still building, no error dialog (which also held back the rating prompt), no deploy with no code.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ProjectDetailStillBuildingTest {
    private val prefs = mutableMapOf<String, FakePrefs>()
    private val context = mockk<Context>(relaxed = true)
    private val projects = mockk<ProjectRepository>(relaxed = true)
    private val auth = mockk<AuthRepository>(relaxed = true)
    private val deploy = mockk<DeployRepository>(relaxed = true)
    private val building = Project(id = "p1", title = "T", status = "building")

    @Before fun setUp() {
        Dispatchers.setMain(StandardTestDispatcher())
        every { context.getSharedPreferences(any(), any()) } answers { prefs.getOrPut(firstArg()) { FakePrefs() } }
        every { context.getString(any<Int>()) } answers { "res:${firstArg<Int>()}" }
        every { context.getString(any<Int>(), *anyVararg()) } answers { "res:${firstArg<Int>()}" }
        every { auth.currentUser } returns AuthUser("u1", "a@b.c", "Ann", null)
    }

    @After fun tearDown() = Dispatchers.resetMain()

    private fun vm() = ProjectDetailViewModel(context, projects, auth, deploy, mockk(relaxed = true), mockk(relaxed = true))
    private fun notReady() = HttpException(Response.error<Any>(409, """{"error":"This app is still being built.","code":"not_ready"}""".toResponseBody()))

    @Test fun preview_while_building_says_still_building_and_deploys_nothing() = runTest {
        coEvery { projects.getProject("p1") } returns building
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        vm.loadPreview(); advanceUntilIdle()
        assertTrue(vm.uiState.value.stillBuilding)
        assertNull(vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isLoadingPreview)
        coVerify(exactly = 0) { deploy.deploy(any(), any(), any(), any()) }
        vm.dismissStillBuilding()
        assertFalse(vm.uiState.value.stillBuilding)
    }

    @Test fun preview_of_an_app_that_finished_since_the_list_was_read_opens_it() = runTest {
        coEvery { projects.getProject("p1") } returns building
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready", previewUrl = "https://prev-p1.vibebuild.cc")
        vm.loadPreview(); advanceUntilIdle()
        assertTrue(vm.uiState.value.showPreview)
        assertEquals("https://prev-p1.vibebuild.cc", vm.uiState.value.previewUrl)
        assertFalse(vm.uiState.value.stillBuilding)
        assertNull(vm.uiState.value.errorMessage)
    }

    @Test fun a_server_not_ready_answer_is_the_same_calm_note_not_an_error() = runTest {
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
        coEvery { deploy.deploy(any(), any(), any(), any()) } answers { throw notReady() } // a fresh answer per call: an error body can be read once
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        vm.loadPreview(); advanceUntilIdle()
        assertTrue(vm.uiState.value.stillBuilding)
        assertNull(vm.uiState.value.errorMessage)

        vm.dismissStillBuilding()
        vm.deployOneTap(); advanceUntilIdle()
        assertTrue(vm.uiState.value.stillBuilding)
        assertNull(vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isDeploying)
        coVerify(exactly = 2) { deploy.deploy(any(), any(), any(), any()) } // one preview, one publish: a not_ready is never retried under new names
    }

    @Test fun publish_while_building_says_still_building() = runTest {
        coEvery { projects.getProject("p1") } returns building
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        vm.showDeployDialog()
        vm.deployProject("my-app"); advanceUntilIdle()
        assertTrue(vm.uiState.value.stillBuilding)
        assertFalse(vm.uiState.value.showDeployDialog)
        assertNull(vm.uiState.value.errorMessage)
        coVerify(exactly = 0) { deploy.deploy(any(), any(), any(), any()) }
    }

    @Test fun another_409_is_still_the_error_it_was() = runTest {
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "T", status = "ready")
        coEvery { deploy.deploy(any(), any(), any(), any()) } throws HttpException(Response.error<Any>(409, """{"error":"That name is taken"}""".toResponseBody()))
        val vm = vm()
        vm.loadProject("p1"); advanceUntilIdle()
        vm.deployProject("my-app"); advanceUntilIdle()
        assertFalse(vm.uiState.value.stillBuilding)
        assertEquals("res:${R.string.err_deploy_failed}", vm.uiState.value.errorMessage)
    }
}
