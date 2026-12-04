package com.kreativekoala.vibecoder.ui.apps

import android.content.Context
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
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
        val vm = ProjectDetailViewModel(context, projects, auth, mockk<DeployRepository>(relaxed = true))
        vm.loadProject("p1"); advanceUntilIdle()
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertEquals("res:${R.string.create_busy_body_free}", vm.uiState.value.errorMessage)
        assertEquals("make it blue", vm.uiState.value.tweakDraft)
    }
}
