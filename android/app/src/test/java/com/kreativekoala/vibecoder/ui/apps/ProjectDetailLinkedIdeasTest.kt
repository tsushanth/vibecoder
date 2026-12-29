package com.kreativekoala.vibecoder.ui.apps

import android.content.Context
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.data.repository.SuggestionRepository
import com.kreativekoala.vibecoder.ui.nextstep.NextStepLink
import com.kreativekoala.vibecoder.ui.nextstep.NextStepLinkTap
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ProjectDetailLinkedIdeasTest {
    private val suggestions = mockk<SuggestionRepository>(relaxed = true)
    private fun vm() = ProjectDetailViewModel(mockk<Context>(relaxed = true), mockk<ProjectRepository>(relaxed = true), mockk<AuthRepository>(relaxed = true), mockk<DeployRepository>(relaxed = true), suggestions, mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true))

    @Before fun setUp() { Dispatchers.setMain(StandardTestDispatcher()); NextStepLink.take("p1") }
    @After fun tearDown() { NextStepLink.take("p1"); Dispatchers.resetMain() }

    @Test fun a_tapped_notice_shows_its_ideas_as_chips() = runTest {
        NextStepLink.offer(NextStepLinkTap("p1", "tok"))
        coEvery { suggestions.opened("tok") } returns listOf("dark_mode", "search")
        val vm = vm()
        vm.showLinkedIdeas("p1"); advanceUntilIdle()
        assertEquals(listOf("dark_mode", "search"), vm.uiState.value.tweakOutcome?.nextSteps?.map { it.id })
        assertNull(NextStepLink.take("p1")) // used up
    }

    @Test fun no_ideas_leaves_the_screen_as_before() = runTest {
        NextStepLink.offer(NextStepLinkTap("p1", "tok"))
        coEvery { suggestions.opened("tok") } returns emptyList()
        val vm = vm()
        vm.showLinkedIdeas("p1"); advanceUntilIdle()
        assertNull(vm.uiState.value.tweakOutcome)
    }

    @Test fun a_notice_for_another_app_is_not_used_here() = runTest {
        NextStepLink.offer(NextStepLinkTap("p2", "tok"))
        val vm = vm()
        vm.showLinkedIdeas("p1"); advanceUntilIdle()
        coVerify(exactly = 0) { suggestions.opened(any()) }
        NextStepLink.take("p2")
    }
}
