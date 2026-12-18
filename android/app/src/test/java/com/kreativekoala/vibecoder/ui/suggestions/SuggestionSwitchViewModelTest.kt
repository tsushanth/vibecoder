package com.kreativekoala.vibecoder.ui.suggestions

import com.kreativekoala.vibecoder.data.repository.ProjectSwitch
import com.kreativekoala.vibecoder.data.repository.SuggestionRepository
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SuggestionSwitchViewModelTest {
    private val repo = mockk<SuggestionRepository>(relaxed = true)
    private val pid = "123e4567-e89b-12d3-a456-426614174000"

    @Before fun setUp() { Dispatchers.setMain(StandardTestDispatcher()) }
    @After fun tearDown() = Dispatchers.resetMain()

    @Test fun the_row_stays_out_when_the_setting_is_unknown() = runTest {
        coEvery { repo.account() } returns null
        val vm = SuggestionSwitchViewModel(repo)
        vm.loadAccount(); advanceUntilIdle()
        assertNull(vm.account.value.enabled)
    }

    @Test fun turning_it_off_is_saved_and_shown() = runTest {
        coEvery { repo.account() } returns true
        coEvery { repo.saveAccount(false) } returns false
        val vm = SuggestionSwitchViewModel(repo)
        vm.loadAccount(); advanceUntilIdle()
        vm.setAccount(false); advanceUntilIdle()
        assertEquals(false, vm.account.value.enabled)
        assertFalse(vm.account.value.failed)
        coVerify(exactly = 1) { repo.saveAccount(false) }
    }

    @Test fun a_save_that_fails_goes_back_and_says_so() = runTest {
        coEvery { repo.account() } returns true
        coEvery { repo.saveAccount(false) } returns null
        val vm = SuggestionSwitchViewModel(repo)
        vm.loadAccount(); advanceUntilIdle()
        vm.setAccount(false); advanceUntilIdle()
        assertEquals(true, vm.account.value.enabled)
        assertTrue(vm.account.value.failed)
        assertFalse(vm.account.value.saving)
    }

    @Test fun an_app_switch_notes_when_the_account_switch_is_off() = runTest {
        coEvery { repo.project(pid) } returns ProjectSwitch(enabled = true, accountEnabled = false)
        val vm = SuggestionSwitchViewModel(repo)
        vm.loadProject(pid); advanceUntilIdle()
        assertTrue(vm.project.value.accountOff)
        assertEquals(true, vm.project.value.enabled)
    }

    @Test fun a_failed_app_save_goes_back() = runTest {
        coEvery { repo.project(pid) } returns ProjectSwitch(enabled = true, accountEnabled = true)
        coEvery { repo.saveProject(pid, false) } returns null
        val vm = SuggestionSwitchViewModel(repo)
        vm.loadProject(pid); advanceUntilIdle()
        vm.setProject(pid, false); advanceUntilIdle()
        assertEquals(true, vm.project.value.enabled)
        assertTrue(vm.project.value.failed)
    }

    @Test fun a_second_tap_while_saving_is_ignored() = runTest {
        coEvery { repo.account() } returns true
        coEvery { repo.saveAccount(any()) } returns false
        val vm = SuggestionSwitchViewModel(repo)
        vm.loadAccount(); advanceUntilIdle()
        vm.setAccount(false)
        vm.setAccount(true) // before the first save is answered
        advanceUntilIdle()
        coVerify(exactly = 1) { repo.saveAccount(any()) }
    }
}
