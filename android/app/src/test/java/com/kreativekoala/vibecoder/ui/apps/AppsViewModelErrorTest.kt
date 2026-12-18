package com.kreativekoala.vibecoder.ui.apps

import android.content.Context
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import io.mockk.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AppsViewModelErrorTest {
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

    @Test fun a_list_that_cannot_be_read_sets_a_plain_error_that_clearError_removes() = runTest {
        coEvery { projects.getMyProjects("u1") } throws RuntimeException("HTTP 504")
        val vm = AppsViewModel(context, projects, auth); advanceUntilIdle()
        assertEquals("res:${R.string.app_data_error_network}", vm.uiState.value.errorMessage)
        assertEquals(emptyList<Project>(), vm.uiState.value.projects)

        vm.clearError()
        assertNull(vm.uiState.value.errorMessage)
    }

    @Test fun a_failed_delete_is_still_reported_after_the_list_is_read_again() = runTest {
        val app = Project(id = "p1", title = "T", status = "ready")
        coEvery { projects.getMyProjects("u1") } returns listOf(app)
        coEvery { projects.deleteProject("p1", "u1") } throws RuntimeException("nope")
        val vm = AppsViewModel(context, projects, auth); advanceUntilIdle()

        vm.deleteProject("p1"); advanceUntilIdle()
        assertEquals("res:${R.string.err_delete_failed}", vm.uiState.value.errorMessage)
        assertEquals(listOf(app), vm.uiState.value.projects)
    }
}
