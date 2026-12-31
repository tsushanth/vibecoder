package com.kreativekoala.vibecoder.ui.create

import com.kreativekoala.vibecoder.data.repository.PlanAttempt
import android.content.Context
import android.content.SharedPreferences
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.data.local.UserPreferences
import com.kreativekoala.vibecoder.data.model.AppVersion
import com.kreativekoala.vibecoder.data.model.AnswerRequest
import com.kreativekoala.vibecoder.data.model.AskOption
import com.kreativekoala.vibecoder.data.model.BuildQuestion
import com.kreativekoala.vibecoder.data.model.BuildPlan
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.data.model.ProjectProgress
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.ChangeNews
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.data.repository.SubscriptionRepository
import com.kreativekoala.vibecoder.data.repository.TemplateRepository
import com.kreativekoala.vibecoder.util.NotificationHelper
import io.mockk.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException

/** Minimal in-memory SharedPreferences. */
class FakePrefs : SharedPreferences {
    val map = mutableMapOf<String, Any?>()
    override fun getAll(): MutableMap<String, *> = map
    override fun getString(k: String, d: String?) = map[k] as String? ?: d
    override fun getStringSet(k: String, d: MutableSet<String>?) = d
    override fun getInt(k: String, d: Int) = map[k] as Int? ?: d
    override fun getLong(k: String, d: Long) = map[k] as Long? ?: d
    override fun getFloat(k: String, d: Float) = map[k] as Float? ?: d
    override fun getBoolean(k: String, d: Boolean) = map[k] as Boolean? ?: d
    override fun contains(k: String) = map.containsKey(k)
    override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
        private val pending = mutableMapOf<String, Any?>()
        private var clear = false
        override fun putString(k: String, v: String?) = apply { pending[k] = v }
        override fun putStringSet(k: String, v: MutableSet<String>?) = apply { pending[k] = v }
        override fun putInt(k: String, v: Int) = apply { pending[k] = v }
        override fun putLong(k: String, v: Long) = apply { pending[k] = v }
        override fun putFloat(k: String, v: Float) = apply { pending[k] = v }
        override fun putBoolean(k: String, v: Boolean) = apply { pending[k] = v }
        override fun remove(k: String) = apply { pending[k] = null }
        override fun clear() = apply { clear = true }
        override fun commit(): Boolean { apply(); return true }
        override fun apply() {
            if (clear) map.clear()
            pending.forEach { (k, v) -> if (v == null) map.remove(k) else map[k] = v }
        }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class CreateViewModelTest {
    private val prefsByName = mutableMapOf<String, FakePrefs>()
    private val context = mockk<Context>(relaxed = true)
    private val projects = mockk<ProjectRepository>(relaxed = true)
    private val auth = mockk<AuthRepository>(relaxed = true)
    private val subs = mockk<SubscriptionRepository>(relaxed = true)
    private val deploy = mockk<DeployRepository>(relaxed = true)
    private val userPrefs = mockk<UserPreferences>(relaxed = true)
    private val templates = mockk<TemplateRepository>(relaxed = true)
    private val modes = mockk<com.kreativekoala.vibecoder.data.repository.BuildModes>(relaxed = true)
    private var draft: Pair<String, String>? = null // (userId, text)
    private val deleted = MutableStateFlow<Set<String>>(emptySet())

    private fun prefs(name: String) = prefsByName.getOrPut(name) { FakePrefs() }
    private val snapshot get() = prefs("chat_snapshot")

    @Before fun setUp() {
        Dispatchers.setMain(StandardTestDispatcher())
        mockkObject(NotificationHelper)
        every { NotificationHelper.showGenerationComplete(any(), any(), any(), any(), any()) } just Runs
        every { context.getSharedPreferences(any(), any()) } answers { prefs(firstArg()) }
        // user-visible text comes from string resources; the fake returns the resource id so tests can tell which one was used
        every { context.getString(any<Int>()) } answers { "res:${firstArg<Int>()}" }
        every { context.getString(any<Int>(), *anyVararg()) } answers { "res:${firstArg<Int>()}" }
        every { auth.currentUser } returns AuthUser("u1", "a@b.c", "Ann", null)
        every { templates.all() } returns emptyList()
        every { projects.deletedIds } returns deleted
        every { userPrefs.pendingGenerationPrompt } returns flowOf(null)
        every { userPrefs.pendingGenerationTime } returns flowOf(null)
        // the unsent description, kept in memory like DataStore would
        coEvery { userPrefs.createDraft(any()) } answers { draft?.takeIf { it.first == firstArg<String>() }?.second }
        coEvery { userPrefs.saveCreateDraft(any(), any()) } answers { draft = firstArg<String>() to secondArg<String>() }
        coEvery { userPrefs.clearCreateDraft() } answers { draft = null }
        coEvery { projects.getSuggestions() } returns emptyList()
        coEvery { projects.planAttempt(any()) } returns PlanAttempt.Failed
        coEvery { projects.getProject(any()) } answers {
            Project(id = firstArg(), title = "T", previewUrl = "https://preview/x", status = "ready")
        }
    }

    @After fun tearDown() {
        unmockkAll()
        Dispatchers.resetMain()
    }

    private fun vm() = CreateViewModel(context, projects, auth, subs, deploy, userPrefs, templates, modes)

    private fun generateEmits(vararg events: SseEvent, thenHang: Boolean = false) {
        every { projects.generate(any(), any(), any(), any()) } returns flow {
            events.forEach { emit(it) }
            if (thenHang) awaitCancellation()
        }
    }

    private val plan = BuildPlan(summary = "A todo app", features = listOf("Add", "Delete"), style = "Dark")

    /** Longer than PlanPolicy.SHORT_PROMPT_MAX_CHARS, so the build goes through the plan step as these tests expect. */
    private val longPrompt = "make a todo app with a dark theme, due dates, drag to reorder, and a weekly summary screen. " +
        "Keep the layout simple, big tap targets, and save everything on the device so it works offline."

    private fun TestScope.startBuild(vm: CreateViewModel, prompt: String = longPrompt) {
        advanceUntilIdle()
        vm.updatePrompt(prompt)
        vm.startGeneration()
    }

    /** Drives a VM to the Ready stage via a queued+result stream. */
    private fun TestScope.readyVm(): CreateViewModel {
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1", previewUrl = "https://preview/x"))
        val vm = vm()
        startBuild(vm)
        advanceUntilIdle()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        return vm
    }

    // ---------- stage transitions ----------

    @Test fun idle_to_planning_to_planReady_to_building_to_ready() = runTest {
        val gate = CompletableDeferred<BuildPlan?>()
        coEvery { projects.planAttempt(any()) } coAnswers { gate.await()?.let { PlanAttempt.Ready(it) } ?: PlanAttempt.Failed }
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1", previewUrl = "https://preview/x"))
        val vm = vm()
        advanceUntilIdle()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)

        vm.updatePrompt(longPrompt)
        vm.startGeneration()
        assertEquals(ChatStage.Planning, vm.uiState.value.chatStage)
        assertEquals(longPrompt, vm.uiState.value.chatPrompt)
        assertEquals("", vm.uiState.value.prompt)

        gate.complete(plan)
        advanceUntilIdle()
        assertEquals(ChatStage.PlanReady, vm.uiState.value.chatStage)
        assertEquals("A todo app", vm.uiState.value.buildPlan!!.summary)

        vm.confirmPlan()
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        advanceUntilIdle()

        val s = vm.uiState.value
        assertEquals(ChatStage.Ready, s.chatStage)
        assertEquals("p1", s.savedProjectId)
        assertEquals(100.0, s.progressPercent, 0.0)
        assertEquals("https://preview/x", s.previewUrl)
        verify { NotificationHelper.showGenerationComplete(any(), any(), any(), "p1", any()) }
        coVerify { userPrefs.clearPendingGeneration() }
    }

    @Test fun the_description_box_holds_no_more_than_the_server_takes() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); advanceUntilIdle()
        vm.updatePrompt("a".repeat(PromptLimit.MAX_CHARS + 500))
        assertEquals(PromptLimit.MAX_CHARS, vm.uiState.value.prompt.length)
        assertTrue(vm.uiState.value.promptCut)
        vm.updatePrompt(vm.uiState.value.prompt + "b") // still full: the note stays
        assertTrue(vm.uiState.value.promptCut)
        vm.updatePrompt("a".repeat(100))
        assertFalse(vm.uiState.value.promptCut)
        vm.updatePrompt("a".repeat(5000))
        vm.startGeneration(); advanceTimeBy(15_000)
        assertEquals(PromptLimit.MAX_CHARS, vm.uiState.value.chatPrompt.length)
        verify { projects.generate(match { it.length == PromptLimit.MAX_CHARS }, any(), any(), any()) }
        vm.cancelGeneration()
    }

    // ---------- unsent description ----------

    @Test fun an_unsent_description_comes_back_after_the_app_is_closed() = runTest {
        val vm = vm(); advanceUntilIdle()
        vm.updatePrompt("a habit tracker")
        vm.updatePrompt("a habit tracker with streaks")
        advanceTimeBy(300)
        assertNull(draft) // not written on every keystroke
        advanceUntilIdle()
        coVerify(exactly = 1) { userPrefs.saveCreateDraft("u1", "a habit tracker with streaks") }
        val again = vm(); advanceUntilIdle()
        assertEquals("a habit tracker with streaks", again.uiState.value.prompt)
    }

    @Test fun starting_a_build_or_a_new_chat_clears_the_draft() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); advanceUntilIdle()
        vm.updatePrompt("A pomodoro timer"); advanceUntilIdle()
        assertNotNull(draft)
        vm.startGeneration(); runCurrent()
        assertNull(draft)
        vm.cancelGeneration(); advanceUntilIdle()
        assertEquals("", vm().also { advanceUntilIdle() }.uiState.value.prompt)

        vm.updatePrompt("another idea"); advanceUntilIdle()
        vm.newChat(); advanceUntilIdle()
        assertNull(draft)
    }

    @Test fun a_draft_never_replaces_typed_text_or_another_users_words() = runTest {
        val gate = CompletableDeferred<String?>()
        coEvery { userPrefs.createDraft(any()) } coAnswers { gate.await() }
        val vm = vm(); runCurrent()
        vm.updatePrompt("typed first")
        gate.complete("old draft"); advanceUntilIdle()
        assertEquals("typed first", vm.uiState.value.prompt)

        coEvery { userPrefs.createDraft(any()) } answers { draft?.takeIf { it.first == firstArg<String>() }?.second }
        draft = "someone-else" to "their idea"
        assertEquals("", vm().also { advanceUntilIdle() }.uiState.value.prompt)
    }

    @Test fun confirmPlan_ignored_unless_planReady() = runTest {
        val vm = vm(); advanceUntilIdle()
        vm.confirmPlan()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
    }

    @Test fun editPrompt_returns_to_idle_with_prompt_restored() = runTest {
        coEvery { projects.planAttempt(any()) } returns PlanAttempt.Ready(plan)
        val vm = vm(); startBuild(vm, longPrompt); advanceUntilIdle()
        assertEquals(ChatStage.PlanReady, vm.uiState.value.chatStage)
        vm.editPrompt()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertEquals(longPrompt, vm.uiState.value.prompt)
        assertNull(vm.uiState.value.buildPlan)
    }

    @Test fun shortPrompt_skipsThePlanAndBuildsAtOnce() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); startBuild(vm, "A pomodoro timer with a task list")
        runCurrent()
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        assertNull(vm.uiState.value.buildPlan)
        coVerify(exactly = 0) { projects.planAttempt(any()) }
        vm.cancelGeneration()
    }

    @Test fun noPlan_goesStraightToBuilding() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); startBuild(vm)
        assertEquals(ChatStage.Planning, vm.uiState.value.chatStage)
        runCurrent()
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        assertNull(vm.uiState.value.buildPlan)
        vm.cancelGeneration()
    }

    @Test fun planUnavailable_retriesOnceAfterRetryAfter_thenShowsThePlan() = runTest {
        var calls = 0
        coEvery { projects.planAttempt(any()) } coAnswers { if (++calls == 1) PlanAttempt.RetryAfter(5_000) else PlanAttempt.Ready(plan) }
        val vm = vm(); startBuild(vm, longPrompt)
        runCurrent()
        assertEquals(ChatStage.Planning, vm.uiState.value.chatStage)
        assertEquals(1, calls)
        advanceTimeBy(4_000); runCurrent()
        assertEquals(1, calls)
        advanceTimeBy(1_500); runCurrent()
        assertEquals(2, calls)
        assertEquals(ChatStage.PlanReady, vm.uiState.value.chatStage)
    }

    @Test fun planUnavailableTwice_buildsWithoutAThirdTry() = runTest {
        var calls = 0
        coEvery { projects.planAttempt(any()) } coAnswers { calls++; PlanAttempt.RetryAfter(5_000) }
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); startBuild(vm, longPrompt)
        advanceTimeBy(30_000); runCurrent()
        assertEquals(2, calls)
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        vm.cancelGeneration()
    }

    @Test fun planTimeout_fallsBackToBuilding() = runTest {
        coEvery { projects.planAttempt(any()) } coAnswers { delay(60_000); PlanAttempt.Ready(plan) }
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); startBuild(vm)
        advanceTimeBy(9_000)
        assertEquals(ChatStage.Planning, vm.uiState.value.chatStage)
        advanceTimeBy(1_500)
        runCurrent()
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        assertNull(vm.uiState.value.buildPlan)
        vm.cancelGeneration()
    }

    @Test fun sse_error_before_queued_fails_build() = runTest {
        generateEmits(SseEvent.Error("boom"))
        val vm = vm(); startBuild(vm); advanceUntilIdle()
        assertEquals(ChatStage.Failed, vm.uiState.value.chatStage)
        assertEquals("boom", vm.uiState.value.buildFailure)
    }

    @Test fun stream_closes_without_projectId_fails() = runTest {
        generateEmits()
        val vm = vm(); startBuild(vm); advanceUntilIdle()
        assertEquals(ChatStage.Failed, vm.uiState.value.chatStage)
        assertNotNull(vm.uiState.value.buildFailure)
    }

    @Test fun systemBusy_returns_to_idle_with_dialog() = runTest {
        generateEmits(SseEvent.Error("busy", systemBusy = true))
        val vm = vm(); startBuild(vm, "idea"); advanceUntilIdle()
        val s = vm.uiState.value
        assertEquals(ChatStage.Idle, s.chatStage)
        assertTrue(s.showSystemBusyDialog)
        assertEquals("idea", s.prompt)
    }

    @Test fun cannotStartWhileBuilding() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); startBuild(vm); advanceTimeBy(10)
        vm.updatePrompt("second"); vm.startGeneration()
        verify(exactly = 1) { projects.generate(any(), any(), any(), any()) }
        vm.cancelGeneration()
    }

    @Test fun promptValidation_blocks_urls_and_code() = runTest {
        val vm = vm(); advanceUntilIdle()
        vm.updatePrompt("clone https://example.com"); vm.startGeneration()
        assertNotNull(vm.uiState.value.errorMessage)
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        vm.clearError()
        vm.updatePrompt("rm -rf /"); vm.startGeneration()
        assertNotNull(vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.urlBlocked)
    }

    @Test fun removeLinksAndBuild_buildsTheRestOfTheDescription() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        val vm = vm(); startBuild(vm, "A recipe app like https://example.com/recipes in green")
        assertTrue(vm.uiState.value.urlBlocked)
        vm.stripUrlsAndStart(); runCurrent()
        assertNull(vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.urlBlocked)
        assertEquals("A recipe app like in green", vm.uiState.value.chatPrompt)
        verify { projects.generate("A recipe app like in green", any(), any(), any()) }
        vm.cancelGeneration()
    }

    @Test fun removeLinksAndBuild_withOnlyLinks_asksForADescription() = runTest {
        val vm = vm(); startBuild(vm, "https://example.com")
        vm.stripUrlsAndStart()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.err_prompt_no_urls}", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.urlBlocked)
        verify(exactly = 0) { projects.generate(any(), any(), any(), any()) }
    }

    @Test fun unreadable_reference_image_shows_an_error_and_a_good_one_does_not() = runTest {
        val vm = vm(); advanceUntilIdle()
        vm.setReferenceImage("aGVsbG8=")
        assertEquals("aGVsbG8=", vm.uiState.value.referenceImageBase64)
        assertNull(vm.uiState.value.errorMessage)
        vm.setImageError()
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.create_image_attach_failed}", vm.uiState.value.errorMessage)
    }

    @Test fun an_image_error_after_a_links_error_does_not_offer_remove_links() = runTest {
        val vm = vm(); startBuild(vm, "A recipe app like https://example.com")
        assertTrue(vm.uiState.value.urlBlocked)
        vm.setImageError()
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.create_image_attach_failed}", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.urlBlocked)
    }

    @Test fun signedOut_cannotGenerate() = runTest {
        every { auth.currentUser } returns null
        val vm = vm(); startBuild(vm)
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.err_sign_in_generate}", vm.uiState.value.errorMessage)
    }

    @Test fun a_busy_server_found_by_polling_shows_the_busy_dialog_not_its_english_error() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        coEvery { projects.getProgress("p1") } returns com.kreativekoala.vibecoder.di.AppModule.provideGson()
            .fromJson("""{"status":"failed","error":"English from the server","systemBusy":true}""", ProjectProgress::class.java)
        val vm = vm(); startBuild(vm, "idea")
        advanceTimeBy(2_100); runCurrent()
        val s = vm.uiState.value
        assertEquals(ChatStage.Idle, s.chatStage)
        assertTrue(s.showSystemBusyDialog)
        assertEquals("idea", s.prompt)
        assertNull(s.buildFailure)
        assertTrue(snapshot.map.isEmpty())
        vm.cancelGeneration()
    }

    @Test fun a_change_the_busy_server_could_not_take_shows_the_busy_dialog() = runTest {
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(SseEvent.Error("English from the server", systemBusy = true))
        val vm = readyVm()
        vm.tweakProject("make it blue"); advanceUntilIdle()
        val s = vm.uiState.value
        assertTrue(s.showSystemBusyDialog)
        assertNull(s.errorMessage)
        assertEquals("make it blue", s.tweakDraft)
        assertEquals(false, s.tweakTurns.single().done)
        vm.newChat()
    }

    @Test fun a_change_to_an_app_deleted_elsewhere_clears_the_chat_and_leaves_the_approved_message_not_the_raw_404() = runTest {
        com.kreativekoala.vibecoder.data.local.GoneProjects.clear()
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(SseEvent.Error("HTTP 404: Project not found", httpStatus = 404))
        val vm = readyVm()
        val pid = vm.uiState.value.savedProjectId ?: vm.uiState.value.buildProjectId
        assertEquals("p1", pid)
        vm.tweakProject("make it blue"); advanceUntilIdle()
        val s = vm.uiState.value
        assertNull("no raw HTTP 404 dialog", s.errorMessage)
        assertEquals(ChatStage.Idle, s.chatStage)
        assertNull(s.savedProjectId)
        assertNull(s.buildProjectId)
        assertTrue(s.tweakTurns.isEmpty())
        assertEquals(false, s.isTweaking)
        assertTrue("off the Apps list", "p1" in com.kreativekoala.vibecoder.data.local.GoneProjects)
        assertTrue("the app-wide snackbar is left to say why", com.kreativekoala.vibecoder.data.local.GoneProjects.notice.value)
        com.kreativekoala.vibecoder.data.local.GoneProjects.clear()
    }

    // ---------- progress polling ----------

    @Test fun progress_endpoint_updates_phase_then_ready() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        coEvery { projects.getProgress("p1") } returnsMany listOf(
            ProjectProgress(status = "building", phase = "Validate", detail = "Linting", percent = 40.0),
            ProjectProgress(status = "ready", phase = "Verify", percent = 100.0)
        )
        val vm = vm(); startBuild(vm)
        advanceTimeBy(2_100)
        assertEquals("Validate", vm.uiState.value.buildPhase)
        assertEquals(40.0, vm.uiState.value.progressPercent, 0.0)
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        advanceTimeBy(2_100)
        runCurrent()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        vm.newChat()
    }

    @Test fun progress_failed_status_fails_with_server_error() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        coEvery { projects.getProgress("p1") } returns ProjectProgress(status = "failed", error = "Generation error")
        val vm = vm(); startBuild(vm)
        advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Failed, vm.uiState.value.chatStage)
        assertEquals("Generation error", vm.uiState.value.buildFailure)
        vm.newChat()
    }

    @Test fun progress_percent_never_goes_backwards() = runTest {
        generateEmits(SseEvent.Queued("p1"), SseEvent.Status(phase = "Generate", progressPercent = 60.0), thenHang = true)
        coEvery { projects.getProgress("p1") } returns ProjectProgress(status = "building", percent = 20.0)
        val vm = vm(); startBuild(vm)
        advanceTimeBy(2_100)
        assertEquals(60.0, vm.uiState.value.progressPercent, 0.0)
        vm.cancelGeneration()
    }

    @Test fun progress404_fallsBackToStatusPolling() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        coEvery { projects.getProgress("p1") } returns null
        val statuses = mutableListOf("building", "ready")
        coEvery { projects.getProject("p1") } answers {
            Project(id = "p1", title = "T", status = statuses.removeAt(0), previewUrl = "https://preview/x")
        }
        val vm = vm(); startBuild(vm)
        advanceTimeBy(9_900)
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        advanceTimeBy(200); runCurrent()     // tick 5 (10s): first status check -> building
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        advanceTimeBy(10_000); runCurrent()  // tick 10 (20s): ready
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        // After two 404s the progress endpoint is no longer hit.
        coVerify(exactly = 2) { projects.getProgress("p1") }
        vm.newChat()
    }

    // ---------- ask, then build ----------

    private val question = BuildQuestion("What would help?", listOf(AskOption("Checklist", "Ticked by hand."), AskOption("Practice panel", "Made-up data.")), 1)

    private fun TestScope.askedVm(vararg after: ProjectProgress): CreateViewModel {
        generateEmits(SseEvent.Queued("p1"))
        coEvery { projects.getProgress("p1") } returnsMany listOf(ProjectProgress(status = "question", question = question), *after)
        val vm = vm(); startBuild(vm, "control my lights")
        advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Question, vm.uiState.value.chatStage)
        return vm
    }

    @Test fun a_question_is_shown_and_kept_for_next_time() = runTest {
        val vm = askedVm()
        assertEquals(question, vm.uiState.value.buildQuestion)
        assertNull(vm.uiState.value.buildFailure)
        assertEquals("Question", snapshot.map["stage"])
        coVerify { userPrefs.clearPendingGeneration() }
        advanceTimeBy(60_000) // it waits: no more polling, no timeout
        coVerify(exactly = 1) { projects.getProgress("p1") }
        vm.newChat()
        assertNull(vm.uiState.value.buildQuestion)
        assertTrue(snapshot.map.isEmpty())
    }

    @Test fun choosing_an_option_builds_it_in_the_same_project() = runTest {
        val sent = slot<AnswerRequest>()
        coEvery { projects.answer("p1", capture(sent)) } just Runs
        val vm = askedVm(ProjectProgress(status = "ready"))
        vm.answerOption(5) // no such option
        vm.answerOption(1); vm.answerOption(1)
        runCurrent()
        assertEquals(ChatStage.Building, vm.uiState.value.chatStage)
        advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        assertEquals("p1", vm.uiState.value.savedProjectId)
        coVerify(exactly = 1) { projects.answer(any(), any()) }
        assertEquals(AnswerRequest("u1", option = 1, text = null, round = 1), sent.captured)
        vm.newChat()
    }

    @Test fun own_words_are_checked_and_a_refused_answer_keeps_the_question() = runTest {
        coEvery { projects.answer(any(), any()) } throws IOException("offline")
        val vm = askedVm()
        vm.answerText("  ")
        vm.answerText("see https://example.com")
        assertNotNull(vm.uiState.value.answerError)
        coVerify(exactly = 0) { projects.answer(any(), any()) }
        vm.answerText("just a diary"); runCurrent()
        assertEquals(ChatStage.Question, vm.uiState.value.chatStage)
        assertFalse(vm.uiState.value.isAnswering)
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.err_build_start}", vm.uiState.value.answerError)
        vm.editPrompt()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertEquals("control my lights", vm.uiState.value.prompt)
    }

    @Test fun an_already_answered_question_just_follows_the_build() = runTest {
        coEvery { projects.answer(any(), any()) } throws HttpException(Response.error<Any>(409, "{}".toResponseBody()))
        val vm = askedVm(ProjectProgress(status = "ready"))
        vm.answerOption(0); advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        vm.newChat()
    }

    @Test fun a_waiting_question_comes_back_after_the_app_is_closed() = runTest {
        askedVm()
        coEvery { projects.getProgress("p1") } returns ProjectProgress(status = "question", question = question)
        val again = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Question, again.uiState.value.chatStage)
        assertEquals("control my lights", again.uiState.value.chatPrompt)
        again.newChat()
    }

    @Test fun a_question_that_cannot_be_shown_is_a_failed_build() = runTest {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        coEvery { projects.getProgress("p1") } returns ProjectProgress(status = "question")
        val vm = vm(); startBuild(vm)
        advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Failed, vm.uiState.value.chatStage)
        vm.newChat()
    }

    // ---------- answers without a build, and notes after one ----------

    private val notes = BuildNotes(changed = "A tap counter.", unchecked = "Not tried yet.", next = "Add a reset button.")
    private val generationCount get() = prefs("vibebuild_paywall_prefs").map["generation_count"]

    private fun TestScope.answeredVm(reply: String = "Hello! What should we build?"): CreateViewModel {
        generateEmits(SseEvent.Queued("p1"))
        coEvery { projects.getProgress("p1") } returns ProjectProgress(status = "reply", reply = reply)
        val vm = vm(); startBuild(vm, "hi")
        advanceTimeBy(2_100); runCurrent()
        return vm
    }

    @Test fun a_greeting_is_answered_and_nothing_is_built_or_counted() = runTest {
        val vm = answeredVm()
        val s = vm.uiState.value
        assertEquals(ChatStage.Answered, s.chatStage)
        assertEquals("hi", s.chatPrompt)
        assertEquals("Hello! What should we build?", s.chatReply)
        assertNull(s.buildProjectId)
        assertNull(s.savedProjectId)
        assertNull(s.buildFailure)
        assertEquals(0, generationCount)
        assertEquals("Answered", snapshot.map["stage"])
        coVerify { userPrefs.clearPendingGeneration() }
        advanceTimeBy(60_000) // no more polling
        coVerify(exactly = 1) { projects.getProgress("p1") }
        coVerify(exactly = 0) { projects.getProject(any()) }
        verify(exactly = 0) { NotificationHelper.showGenerationComplete(any(), any(), any(), any(), any()) }
    }

    @Test fun the_next_message_after_an_answer_is_sent_from_the_same_screen() = runTest {
        val vm = answeredVm()
        generateEmits(SseEvent.Queued("p2"), thenHang = true)
        vm.updatePrompt("a tap counter"); vm.startGeneration(); runCurrent()
        val s = vm.uiState.value
        assertEquals(ChatStage.Building, s.chatStage)
        assertEquals("a tap counter", s.chatPrompt)
        assertNull(s.chatReply)
        assertEquals("p2", snapshot.map["projectId"])
        vm.cancelGeneration()
    }

    @Test fun an_answer_is_still_there_after_the_app_is_closed_until_a_new_chat() = runTest {
        answeredVm()
        val again = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Answered, again.uiState.value.chatStage)
        assertEquals("Hello! What should we build?", again.uiState.value.chatReply)
        again.newChat()
        assertNull(again.uiState.value.chatReply)
        assertTrue(snapshot.map.isEmpty())
    }

    @Test fun a_build_interrupted_by_a_restart_is_followed_by_its_project() = runTest {
        // The app was closed right after sending: the answer leaves no project to find by its words.
        snapshot.map.putAll(mapOf("stage" to "Building", "userId" to "u1", "projectId" to "p1", "prompt" to "hi"))
        every { userPrefs.pendingGenerationPrompt } returns flowOf("hi")
        every { userPrefs.pendingGenerationTime } returns flowOf(System.currentTimeMillis().toString())
        coEvery { projects.getProgress("p1") } returns ProjectProgress(status = "reply", reply = "Hello.")
        val vm = vm(); advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Answered, vm.uiState.value.chatStage)
        assertEquals("Hello.", vm.uiState.value.chatReply)
        coVerify(exactly = 0) { projects.getMyProjects(any()) }
    }

    private fun TestScope.builtVm(progress: ProjectProgress): CreateViewModel {
        generateEmits(SseEvent.Queued("p1"), thenHang = true)
        coEvery { projects.getProgress("p1") } returns progress
        val vm = vm(); startBuild(vm, "a tap counter")
        advanceTimeBy(2_100); runCurrent()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        return vm
    }

    @Test fun notes_after_a_build_are_shown_and_kept() = runTest {
        val vm = builtVm(ProjectProgress(status = "ready", notes = notes))
        assertEquals(notes, vm.uiState.value.buildNotes)
        val again = vm(); advanceUntilIdle()
        assertEquals(notes, again.uiState.value.buildNotes)
        again.newChat()
        assertNull(again.uiState.value.buildNotes)
        vm.newChat()
    }

    @Test fun a_build_from_an_older_server_is_ready_without_notes() = runTest {
        val vm = builtVm(ProjectProgress(status = "ready"))
        assertNull(vm.uiState.value.buildNotes)
        assertNotNull(vm.uiState.value.previewUrl)
        vm.newChat()
    }

    private fun tweakEmits(vararg events: SseEvent) {
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(*events)
    }

    @Test fun a_question_about_the_app_is_answered_and_nothing_changes() = runTest {
        val vm = builtVm(ProjectProgress(status = "ready"))
        tweakEmits(SseEvent.Reply("Press Publish to get a link."))
        vm.tweakProject("how do I share this?"); advanceUntilIdle()
        val s = vm.uiState.value
        assertFalse(s.isTweaking)
        assertEquals(TweakTurn("how do I share this?", done = true, reply = "Press Publish to get a link."), s.tweakTurns.single().copy(sentAtMs = 0))
        assertFalse(s.tweakTurns.single().changedApp)
        assertEquals("Press Publish to get a link.", s.tweakOutcome!!.reply)
        assertEquals(0, s.versionNumber)
        assertNull(s.tweakDraft)
        assertNull(prefs("unsent_tweaks").map["p1"])
        vm.dismissTweakOutcome()
        assertNull(vm.uiState.value.tweakOutcome)
        vm.newChat()
    }

    @Test fun a_change_shows_its_notes_and_one_that_changed_nothing_makes_no_version() = runTest {
        mockkObject(com.kreativekoala.vibecoder.util.ZipExtractor)
        every { com.kreativekoala.vibecoder.util.ZipExtractor.extractBundle(any(), any()) } returns java.io.File("x")
        var history = listOf(AppVersion("a1"))
        coEvery { projects.getVersions("p1") } answers { history }
        val vm = builtVm(ProjectProgress(status = "ready"))
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.versionNumber) // the chip counts the history list, which starts with the build itself
        history = listOf(AppVersion("b2"), AppVersion("a1"))
        tweakEmits(SseEvent.Result(bundle = "B", notes = notes))
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertEquals(TweakOutcome(notes = notes), vm.uiState.value.tweakOutcome)
        assertEquals(2, vm.uiState.value.versionNumber)
        val nothing = BuildNotes(unchecked = "Not tried.", unchanged = true)
        tweakEmits(SseEvent.Result(bundle = "B", notes = nothing))
        vm.tweakProject("fix it"); advanceUntilIdle()
        assertEquals(2, vm.uiState.value.versionNumber)
        assertEquals(listOf(true, false), vm.uiState.value.tweakTurns.map { it.changedApp })
        history = listOf(AppVersion("c3"), AppVersion("b2"), AppVersion("a1"))
        tweakEmits(SseEvent.Result(bundle = "B")) // an older server: no notes
        vm.tweakProject("bigger"); advanceUntilIdle()
        assertNull(vm.uiState.value.tweakOutcome)
        assertNull(vm.uiState.value.tweakTurns.last().notes)
        assertEquals(3, vm.uiState.value.versionNumber)
        vm.newChat()
    }

    @Test fun the_version_count_is_never_lower_than_the_change_just_made_and_survives_android_closing_the_app() = runTest {
        mockkObject(com.kreativekoala.vibecoder.util.ZipExtractor)
        every { com.kreativekoala.vibecoder.util.ZipExtractor.extractBundle(any(), any()) } returns java.io.File("x")
        var history = listOf(AppVersion("a1"))
        coEvery { projects.getVersions("p1") } answers { history }
        val vm = builtVm(ProjectProgress(status = "ready"))
        advanceUntilIdle()
        tweakEmits(SseEvent.Result(bundle = "B", notes = notes))
        vm.tweakProject("make it blue"); advanceUntilIdle() // the server does not list the new version yet
        assertEquals(2, vm.uiState.value.versionNumber)
        assertEquals(2, snapshot.map["versions"])
        // Android closed the app; the history is now listed in full and the restored screen shows the same number at once
        history = listOf(AppVersion("b2"), AppVersion("a1"))
        coEvery { projects.getVersions("p1") } coAnswers { kotlinx.coroutines.delay(5_000); history }
        val again = vm(); runCurrent(); advanceTimeBy(1_000); runCurrent()
        assertEquals(ChatStage.Ready, again.uiState.value.chatStage)
        assertEquals(2, again.uiState.value.versionNumber)
        advanceUntilIdle()
        assertEquals(2, again.uiState.value.versionNumber)
        again.newChat(); vm.newChat()
    }

    @Test fun opening_the_history_makes_the_chip_agree_with_the_list() = runTest {
        var history = listOf(AppVersion("a1"))
        coEvery { projects.getVersions("p1") } answers { history }
        val vm = builtVm(ProjectProgress(status = "ready"))
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.versionNumber)
        history = listOf(AppVersion("c3"), AppVersion("b2"), AppVersion("a1")) // changed on the website meanwhile
        vm.versionHistory.open("p1"); advanceUntilIdle()
        assertEquals(3, vm.versionHistory.state.value.versions.size)
        assertEquals(3, vm.uiState.value.versionNumber)
        vm.newChat()
    }

    @Test fun opening_the_preview_after_a_first_build_reads_the_history_again_so_the_chip_shows_v1() = runTest {
        mockkObject(com.kreativekoala.vibecoder.util.ZipExtractor)
        every { com.kreativekoala.vibecoder.util.ZipExtractor.extractBundle(any(), any()) } returns java.io.File("x")
        // the build finished but its code repo is not made yet: the history is empty, read and read again
        var history = emptyList<AppVersion>()
        coEvery { projects.getVersions("p1") } answers { history }
        val vm = builtVm(ProjectProgress(status = "ready"))
        advanceUntilIdle()
        assertEquals(0, vm.uiState.value.versionNumber) // 2.8.3 stopped here: the chip stayed hidden
        history = listOf(AppVersion("a1")) // the repo is there now; the history sheet would list v1
        vm.openPreview(); advanceUntilIdle()
        assertEquals(1, vm.uiState.value.versionNumber)
        assertEquals(1, snapshot.map["versions"])
        vm.versionHistory.open("p1"); advanceUntilIdle()
        assertEquals(vm.versionHistory.state.value.versions.size, vm.uiState.value.versionNumber)
        // one change: v2
        history = listOf(AppVersion("b2"), AppVersion("a1"))
        tweakEmits(SseEvent.Result(bundle = "B", notes = notes))
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertEquals(2, vm.uiState.value.versionNumber)
        vm.closePreview(); vm.openPreview(); advanceUntilIdle()
        assertEquals(2, vm.uiState.value.versionNumber)
        vm.newChat()
    }

    @Test fun a_history_made_a_moment_after_the_build_is_picked_up_without_reopening() = runTest {
        var calls = 0
        coEvery { projects.getVersions("p1") } answers { if (++calls <= 2) emptyList() else listOf(AppVersion("a1")) }
        val vm = builtVm(ProjectProgress(status = "ready"))
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.versionNumber)
        assertEquals(3, calls) // asked again only while empty, then stopped
        vm.newChat()
    }

    @Test fun an_empty_history_is_asked_again_a_few_times_then_left() = runTest {
        var calls = 0
        val n = com.kreativekoala.vibecoder.ui.preview.readVersionCount(listOf(10L, 20L)) { calls++; 0 }
        assertEquals(0, n)
        assertEquals(3, calls)
        calls = 0
        assertEquals(2, com.kreativekoala.vibecoder.ui.preview.readVersionCount(listOf(10L, 20L)) { calls++; 2 })
        assertEquals(1, calls)
    }

    // ---------- the app shown here was deleted from My Apps ----------

    @Test fun the_chat_closes_when_its_app_is_deleted_and_stays_when_another_is() = runTest {
        snapshot.map.putAll(mapOf("stage" to "Ready", "userId" to "u1", "projectId" to "p1", "prompt" to "a counter"))
        val vm = vm(); advanceUntilIdle()
        assertEquals("p1", vm.uiState.value.savedProjectId)
        deleted.value = setOf("other"); advanceUntilIdle()
        assertEquals("p1", vm.uiState.value.savedProjectId)
        deleted.value = setOf("other", "p1"); advanceUntilIdle()
        assertNull(vm.uiState.value.savedProjectId)
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertTrue(snapshot.map.isEmpty())
    }

    @Test fun deleted_policy() {
        assertTrue(DeletedProjectPolicy.showsDeleted("p1", null, setOf("p1")))
        assertTrue(DeletedProjectPolicy.showsDeleted(null, "p2", setOf("p2")))
        assertFalse(DeletedProjectPolicy.showsDeleted("p1", "p1", setOf("p3")))
        assertFalse(DeletedProjectPolicy.showsDeleted(null, null, setOf("p1")))
    }

    // ---------- a change that was running when the app was closed ----------

    private fun closedDuringAChange() {
        snapshot.map.putAll(mapOf("stage" to "Ready", "userId" to "u1", "projectId" to "p1", "prompt" to "a counter", "notesChanged" to "A counter.",
            "turns" to TurnStore.write(listOf(TweakTurn("Make the Plus button green", sentAtMs = 5_000L)))))
        prefs("unsent_tweaks").map.putAll(mapOf("p1" to "Make the Plus button green", "sent:p1" to 5_000L))
    }

    @Test fun reopened_during_a_change_shows_it_running_then_its_notes_and_drops_the_draft() = runTest {
        closedDuringAChange()
        val done = CompletableDeferred<Unit>()
        val notes = BuildNotes(changed = "The Plus button is green.")
        every { projects.followChange("p1", "u1", any()) } returns flow { emit(ChangeNews.StillRunning); done.await(); emit(ChangeNews.Applied(notes)) }
        val vm = vm(); advanceUntilIdle()
        assertTrue(vm.uiState.value.isTweaking)
        assertNull(vm.uiState.value.tweakTurns.single().done)
        assertNull(vm.uiState.value.tweakDraft)
        done.complete(Unit); advanceUntilIdle()
        assertFalse(vm.uiState.value.isTweaking)
        assertEquals(notes, vm.uiState.value.tweakTurns.single().notes)
        assertEquals(true, vm.uiState.value.tweakTurns.single().done)
        assertTrue(prefs("unsent_tweaks").map.isEmpty())
        // and it is still there after the next start, with nothing left to ask
        clearMocks(projects, answers = false, recordedCalls = true)
        val again = vm(); advanceUntilIdle()
        assertEquals(notes, again.uiState.value.tweakTurns.single().notes)
        verify(exactly = 0) { projects.followChange(any(), any(), any()) }
    }

    @Test fun reopened_after_a_change_that_did_not_go_through_puts_the_words_back() = runTest {
        closedDuringAChange()
        every { projects.followChange("p1", "u1", any()) } returns flowOf(ChangeNews.Failed)
        val vm = vm(); advanceUntilIdle()
        assertEquals(false, vm.uiState.value.tweakTurns.single().done)
        assertEquals("Make the Plus button green", vm.uiState.value.tweakDraft)
        assertNull(prefs("unsent_tweaks").map["sent:p1"])
    }

    @Test fun reopened_offline_claims_nothing_and_asks_again_next_time() = runTest {
        closedDuringAChange()
        every { projects.followChange("p1", "u1", any()) } returns flowOf(ChangeNews.Unconfirmed)
        val vm = vm(); advanceUntilIdle()
        assertTrue(vm.uiState.value.tweakTurns.isEmpty())
        assertFalse(vm.uiState.value.isTweaking)
        vm(); advanceUntilIdle()
        verify(exactly = 2) { projects.followChange(any(), any(), any()) }
    }

    @Test fun a_change_that_succeeds_normally_keeps_its_notes_after_a_restart() = runTest {
        val vm = readyVm()
        val notes = BuildNotes(changed = "Now blue.")
        every { projects.tweak(any(), any(), any(), any()) } returns flowOf(SseEvent.Result(bundle = "", notes = notes))
        mockkObject(com.kreativekoala.vibecoder.util.ZipExtractor)
        every { com.kreativekoala.vibecoder.util.ZipExtractor.extractBundle(any(), any()) } returns java.io.File("x")
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertEquals(notes, TurnStore.read(snapshot.map["turns"] as String).single().notes)
        assertTrue(prefs("unsent_tweaks").map.isEmpty())
    }

    // ---------- snapshot ----------

    @Test fun snapshot_saved_when_ready_and_building() = runTest {
        val vm = readyVm()
        assertEquals("Ready", snapshot.map["stage"])
        assertEquals("p1", snapshot.map["projectId"])
        assertEquals("u1", snapshot.map["userId"])
        assertEquals(longPrompt, snapshot.map["prompt"])
        vm.newChat()
    }

    @Test fun snapshot_cleared_on_newChat_cancel_and_failure() = runTest {
        val vm = readyVm()
        vm.newChat()
        assertTrue(snapshot.map.isEmpty())

        generateEmits(SseEvent.Error("boom"))
        vm.updatePrompt("again"); vm.startGeneration(); advanceUntilIdle()
        assertEquals(ChatStage.Failed, vm.uiState.value.chatStage)
        assertTrue(snapshot.map.isEmpty())

        generateEmits(SseEvent.Queued("p2"), thenHang = true)
        vm.newChat()
        vm.updatePrompt("third"); vm.startGeneration(); advanceTimeBy(50)
        assertEquals("Building", snapshot.map["stage"])
        vm.cancelGeneration()
        assertTrue(snapshot.map.isEmpty())
    }

    private fun seedReadySnapshot(userId: String = "u1") {
        snapshot.map.putAll(mapOf(
            "stage" to "Ready", "userId" to userId, "projectId" to "p9",
            "prompt" to "old prompt", "planSummary" to "old summary"
        ))
    }

    @Test fun snapshot_restored_into_ready_state() = runTest {
        seedReadySnapshot()
        val vm = vm(); advanceUntilIdle()
        val s = vm.uiState.value
        assertEquals(ChatStage.Ready, s.chatStage)
        assertEquals("old prompt", s.chatPrompt)
        assertEquals("old summary", s.buildPlan!!.summary)
        assertEquals("p9", s.savedProjectId)
        assertEquals("https://preview/x", s.previewUrl)
    }

    @Test fun snapshot_restore_without_saved_times_has_no_bogus_start() = runTest {
        // An older snapshot has no times; the start must stay 0 (timer hidden), never "finished minus 0".
        seedReadySnapshot()
        val vm = vm(); advanceUntilIdle()
        val s = vm.uiState.value
        assertEquals(0L, s.buildStartedAtMs)
        assertNull(com.kreativekoala.vibecoder.ui.create.BuildTimer.label(s.buildStartedAtMs, s.buildFinishedAtMs ?: 0L))
    }

    @Test fun snapshot_restore_keeps_the_saved_build_duration() = runTest {
        seedReadySnapshot()
        snapshot.map["startedAtMs"] = 1_700_000_000_000L
        snapshot.map["finishedAtMs"] = 1_700_000_095_000L
        val vm = vm(); advanceUntilIdle()
        val s = vm.uiState.value
        assertEquals("1:35", com.kreativekoala.vibecoder.ui.create.BuildTimer.label(s.buildStartedAtMs, s.buildFinishedAtMs!!))
    }

    @Test fun snapshot_saves_the_build_times_when_ready() = runTest {
        val vm = readyVm()
        val start = snapshot.map["startedAtMs"] as Long
        val finish = snapshot.map["finishedAtMs"] as Long
        assertTrue(start > 0L && finish >= start)
        vm.newChat()
    }

    @Test fun snapshot_for_other_user_is_discarded() = runTest {
        seedReadySnapshot(userId = "someone-else")
        val vm = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertTrue(snapshot.map.isEmpty())
    }

    @Test fun snapshot_cleared_when_project_404() = runTest {
        seedReadySnapshot()
        coEvery { projects.getProject("p9") } throws HttpException(Response.error<Any>(404, "".toResponseBody()))
        val vm = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertTrue(snapshot.map.isEmpty())
    }

    @Test fun snapshot_cleared_when_project_null() = runTest {
        seedReadySnapshot()
        coEvery { projects.getProject("p9") } returns null
        val vm = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertTrue(snapshot.map.isEmpty())
    }

    @Test fun snapshot_kept_on_transient_network_error() = runTest {
        seedReadySnapshot()
        coEvery { projects.getProject("p9") } throws IOException("offline")
        val vm = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertEquals("Ready", snapshot.map["stage"])
    }

    @Test fun snapshot_ignored_when_stage_not_ready() = runTest {
        snapshot.map.putAll(mapOf("stage" to "Building", "userId" to "u1", "projectId" to "p9"))
        val vm = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        coVerify(exactly = 0) { projects.getProject("p9") }
    }

    // ---------- "Enjoying?" moment (owner 2026-12-29: on the result screen, after activation or any finished action) ----------
    // The view model only remembers the moment; EnjoyMoment.ready (EnjoyMomentTest) decides when the screen runs it.

    private val BUILD = com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_BUILD
    private val CHANGE = com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_CHANGE

    @Test fun a_finished_build_remembers_the_activation_moment_and_keeps_it_through_preview_open_and_close() = runTest {
        val vm = readyVm()
        assertEquals(BUILD, vm.uiState.value.pendingEnjoy?.placement)
        assertFalse(vm.uiState.value.pendingEnjoy!!.awaitingReturn)
        vm.openPreview(); advanceUntilIdle()
        assertEquals(BUILD, vm.uiState.value.pendingEnjoy?.placement) // shown while the preview is up, by the screen
        vm.closePreview(); advanceUntilIdle()
        assertEquals(BUILD, vm.uiState.value.pendingEnjoy?.placement) // closing is not the moment any more
        vm.enjoyMomentHandled()
        assertNull(vm.uiState.value.pendingEnjoy)
        vm.openPreview(); vm.closePreview(); advanceUntilIdle()
        assertNull(vm.uiState.value.pendingEnjoy)                     // once per finished build
        vm.newChat()
    }

    @Test fun a_new_chat_drops_a_moment_whose_result_is_gone() = runTest {
        val vm = readyVm()
        vm.newChat(); advanceUntilIdle()
        assertNull(vm.uiState.value.pendingEnjoy)
    }

    @Test fun no_moment_for_a_build_with_nothing_to_preview() = runTest {
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1"))
        coEvery { projects.getProject("p1") } returns null
        val vm = vm()
        startBuild(vm)
        advanceUntilIdle()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        assertNull(vm.uiState.value.pendingEnjoy)
    }

    @Test fun a_change_that_fails_does_not_make_a_moment() = runTest {
        every { projects.tweak(any(), any(), any()) } returns flowOf(SseEvent.Error("nope"))
        val vm = readyVm()
        vm.enjoyMomentHandled()
        vm.openPreview()
        vm.tweakProject("x"); advanceUntilIdle()
        assertNull(vm.uiState.value.pendingEnjoy)
    }

    @Test fun a_finished_change_replaces_the_moment_and_is_not_held_for_the_preview_to_close() = runTest {
        mockkObject(com.kreativekoala.vibecoder.util.ZipExtractor)
        every { com.kreativekoala.vibecoder.util.ZipExtractor.extractBundle(any(), any()) } returns java.io.File("x")
        val vm = builtVm(ProjectProgress(status = "ready"))
        advanceUntilIdle()
        vm.openPreview()
        tweakEmits(SseEvent.Result(bundle = "B", notes = notes))
        vm.tweakProject("make it blue"); advanceUntilIdle()
        assertTrue(vm.uiState.value.showPreview)
        assertEquals(CHANGE, vm.uiState.value.pendingEnjoy?.placement)
        vm.newChat()
    }

    @Test fun fixing_a_broken_app_drops_the_moment() = runTest {
        every { projects.tweak(any(), any(), any()) } returns flowOf(SseEvent.Error("nope"))
        val vm = readyVm()
        vm.openPreview()
        vm.tweakProject("fix it", runtimeErrors = listOf("TypeError: x is undefined")); advanceUntilIdle()
        assertNull(vm.uiState.value.pendingEnjoy)
    }

    @Test fun a_change_that_did_not_go_through_keeps_its_words() = runTest {
        every { projects.tweak(any(), any(), any()) } returns flowOf(SseEvent.Error("Software caused connection abort", connectionLost = true))
        val vm = readyVm()
        vm.tweakProject("  add a dark mode switch "); advanceUntilIdle()
        assertEquals("add a dark mode switch", vm.uiState.value.tweakDraft)
        assertFalse(vm.uiState.value.isTweaking)
        assertEquals("add a dark mode switch", prefs("unsent_tweaks").map["p1"])
        vm.dropTweakDraft()
        assertNull(vm.uiState.value.tweakDraft)
        assertNull(prefs("unsent_tweaks").map["p1"])
    }

    // ---------- free generation limit ----------

    @Test fun allFree_never_blocks_a_build_even_far_past_the_old_limit() = runTest {
        // The old client-side cap (a hard paywall at FREE_GENERATION_LIMIT builds) is off while Monetization.ALL_FREE is true.
        prefs("vibebuild_paywall_prefs").map["generation_count"] = MainActivity.FREE_GENERATION_LIMIT + 500
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1"))
        val vm = vm(); startBuild(vm); advanceUntilIdle()
        assertFalse(vm.uiState.value.showHardPaywall)
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
    }

    @Test fun freeLimit_allows_below_limit_and_increments_count() = runTest {
        prefs("vibebuild_paywall_prefs").map["generation_count"] = MainActivity.FREE_GENERATION_LIMIT - 1
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1"))
        val vm = vm(); startBuild(vm); advanceUntilIdle()
        assertFalse(vm.uiState.value.showHardPaywall)
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        assertEquals(MainActivity.FREE_GENERATION_LIMIT, prefs("vibebuild_paywall_prefs").map["generation_count"])
    }

    @Test fun premium_bypasses_limit() = runTest {
        prefs("vibebuild_paywall_prefs").map["generation_count"] = MainActivity.FREE_GENERATION_LIMIT + 50
        prefs("vibebuild_paywall_prefs").map["is_premium"] = true
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1"))
        val vm = vm(); startBuild(vm); advanceUntilIdle()
        assertFalse(vm.uiState.value.showHardPaywall)
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
    }

    @Test fun paywall_success_clears_hard_paywall() = runTest {
        prefs("vibebuild_paywall_prefs").map["generation_count"] = MainActivity.FREE_GENERATION_LIMIT
        val vm = vm(); startBuild(vm)
        vm.onPaywallPurchaseSuccess()
        assertFalse(vm.uiState.value.showHardPaywall)
    }

    // ---------- slides and an attached document (server modes) ----------

    @Test fun modes_off_slides_pick_is_ignored_and_the_request_is_as_before() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes.OFF
        generateEmits(SseEvent.Queued("p1"), SseEvent.Result(projectId = "p1"))
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setSlidesMode(true)
        assertFalse(vm.uiState.value.slidesMode)
        vm.updatePrompt("a tap counter"); vm.startGeneration(); advanceUntilIdle()
        coVerify(exactly = 0) { projects.planAttempt(any(), any()) } // short prompt: straight to the build, as today
        verify { projects.generate("a tap counter", any(), any(), any(), any(), null, null) }
    }

    @Test fun slides_always_show_the_outline_and_build_a_deck() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(slides = true, sourceDoc = false)
        coEvery { projects.planAttempt(any(), "slides") } returns PlanAttempt.Ready(BuildPlan(summary = "", features = listOf("Intro", "Numbers")))
        every { projects.generate(any(), any(), any(), any(), any(), any(), any()) } returns flow { emit(SseEvent.Queued("p1")); awaitCancellation() }
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setSlidesMode(true)
        vm.updatePrompt("Q3 review"); vm.startGeneration(); advanceUntilIdle()
        assertEquals(ChatStage.PlanReady, vm.uiState.value.chatStage)
        assertTrue(vm.uiState.value.chatSlides)
        vm.confirmPlan(); runCurrent()
        verify { projects.generate("Q3 review", any(), any(), any(), any(), "slides", null) }
        vm.cancelGeneration()
        assertTrue(vm.uiState.value.slidesMode) // Edit puts the Slides pick back
    }

    @Test fun mode_switched_off_later_drops_the_slides_pick() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(slides = true, sourceDoc = true)
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setSlidesMode(true)
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes.OFF
        vm.refreshModes(); advanceUntilIdle()
        assertFalse(vm.uiState.value.slidesMode)
        assertNull(vm.uiState.value.sourceDoc)
    }

    // ---------- dashboard from a spreadsheet (server mode dataDash) ----------

    @Test fun dashboard_pick_is_ignored_while_the_mode_is_off() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(slides = true)
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setDashMode(true)
        assertFalse(vm.uiState.value.dashMode)
    }

    @Test fun dashboard_without_a_spreadsheet_says_so_and_sends_nothing() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(dataDash = true)
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setDashMode(true)
        vm.updatePrompt("revenue by month"); vm.startGeneration(); advanceUntilIdle()
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.dash_file_err_missing}", vm.uiState.value.errorMessage)
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        verify(exactly = 0) { projects.generate(any(), any(), any(), any(), any(), any(), any(), any()) }
    }

    @Test fun dashboard_builds_from_the_spreadsheet_without_an_outline() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(slides = true, dataDash = true)
        every { projects.generate(any(), any(), any(), any(), any(), any(), any(), any()) } returns flow { emit(SseEvent.Queued("p1")); awaitCancellation() }
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setSlidesMode(true); vm.setDashMode(true)
        assertFalse(vm.uiState.value.slidesMode) // one pick at a time
        val file = com.kreativekoala.vibecoder.data.model.DataFile("sales.csv", "YSxiCjEsMgo=")
        vm.setDataFileForTest(file)
        vm.updatePrompt("Show revenue by month and by region, with the best region highlighted at the top of the page"); vm.startGeneration(); runCurrent()
        coVerify(exactly = 0) { projects.planAttempt(any(), any()) } // a long prompt, still no app outline
        verify { projects.generate(any(), any(), any(), any(), any(), "dashboard", null, file) }
        assertTrue(vm.uiState.value.chatDash)
        assertNull(vm.uiState.value.dataFile)
        vm.cancelGeneration()
        assertTrue(vm.uiState.value.dashMode) // Edit puts the pick and the file back
        assertEquals(file, vm.uiState.value.dataFile)
    }

    @Test fun dashboard_mode_switched_off_later_drops_the_pick_and_file() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(dataDash = true)
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setDashMode(true); vm.setDataFileForTest(com.kreativekoala.vibecoder.data.model.DataFile("a.csv", "YQ=="))
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes.OFF
        vm.refreshModes(); advanceUntilIdle()
        assertFalse(vm.uiState.value.dashMode)
        assertNull(vm.uiState.value.dataFile)
    }

    // ---------- a deck or dashboard keeps its kind after the app is closed (S22 check of 121) ----------

    @Test fun a_finished_dashboard_restored_after_a_relaunch_is_still_a_dashboard() = runTest {
        coEvery { modes.refresh() } returns com.kreativekoala.vibecoder.data.repository.Modes(dataDash = true)
        every { projects.generate(any(), any(), any(), any(), any(), any(), any(), any()) } returns
            flow { emit(SseEvent.Queued("p1")); emit(SseEvent.Result(projectId = "p1", previewUrl = "https://preview/x")) }
        val vm = vm(); vm.refreshModes(); advanceUntilIdle()
        vm.setDashMode(true); vm.setDataFileForTest(com.kreativekoala.vibecoder.data.model.DataFile("sales.csv", "YSxiCjEsMgo="))
        vm.updatePrompt("revenue by month"); vm.startGeneration(); advanceUntilIdle()
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        assertTrue(vm.uiState.value.chatDash)
        assertEquals("dashboard", snapshot.map["outputKind"])
        // force-stop and relaunch: a new view model reads the saved chat back (the project says "web_app", no bundle here)
        val again = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Ready, again.uiState.value.chatStage)
        assertTrue(again.uiState.value.chatDash)
        assertFalse(again.uiState.value.chatSlides)
        again.newChat(); vm.newChat()
    }

    @Test fun a_deck_saved_by_121_without_its_kind_is_recognised_from_its_bundle() = runTest {
        val dir = kotlin.io.path.createTempDirectory("deck").toFile().apply {
            java.io.File(this, "index.html").writeText("x"); java.io.File(this, "deck.json").writeText("{}")
        }
        mockkObject(com.kreativekoala.vibecoder.util.ZipExtractor)
        every { com.kreativekoala.vibecoder.util.ZipExtractor.extractBundle(any(), any()) } returns dir
        coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "Deck", previewUrl = "https://preview/x", status = "ready", bundle = "B")
        snapshot.map.putAll(mapOf("stage" to "Ready", "userId" to "u1", "projectId" to "p1", "prompt" to "a 3 slide deck"))
        val vm = vm(); advanceUntilIdle()
        // the bundle is unzipped on Dispatchers.IO, outside the test clock: give it real time
        repeat(100) { if (vm.uiState.value.chatStage != ChatStage.Ready) { Thread.sleep(20); advanceUntilIdle() } }
        assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
        assertTrue(vm.uiState.value.chatSlides)
        assertFalse(vm.uiState.value.chatDash)
        dir.deleteRecursively(); vm.newChat()
    }

    @Test fun a_restored_deck_with_its_saved_kind_and_an_app_stay_what_they_were() = runTest {
        snapshot.map.putAll(mapOf("stage" to "Ready", "userId" to "u1", "projectId" to "p1", "prompt" to "deck", "outputKind" to "slides"))
        val deck = vm(); advanceUntilIdle()
        assertTrue(deck.uiState.value.chatSlides)
        assertFalse(deck.uiState.value.chatDash)
        deck.newChat()
        snapshot.map.putAll(mapOf("stage" to "Ready", "userId" to "u1", "projectId" to "p1", "prompt" to "todo", "outputKind" to "app"))
        val app = vm(); advanceUntilIdle()
        assertEquals(ChatStage.Ready, app.uiState.value.chatStage)
        assertFalse(app.uiState.value.chatSlides)
        assertFalse(app.uiState.value.chatDash)
        app.newChat()
    }

    // ---------- taps that cannot go through say so (owner rule 2026-12-29) ----------

    @Test fun publish_answered_without_a_link_says_it_did_not_publish() = runTest {
        val vm = readyVm()
        coEvery { deploy.deploy(any(), any(), any(), any()) } returns com.kreativekoala.vibecoder.data.model.DeployResponse(success = false, url = null)
        vm.showDeployDialog()
        vm.publishProject("my-app"); advanceUntilIdle()
        assertFalse(vm.uiState.value.isDeploying)
        assertNull(vm.uiState.value.deployedUrl)
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.err_deploy_retry}", vm.uiState.value.errorMessage)
    }

    @Test fun publish_after_the_session_ended_says_sign_in_instead_of_nothing() = runTest {
        val vm = readyVm()
        vm.showDeployDialog()
        every { auth.currentUser } returns null
        vm.publishProject("my-app"); advanceUntilIdle()
        assertFalse(vm.uiState.value.showDeployDialog)
        assertFalse(vm.uiState.value.isDeploying)
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.err_sign_in_changes}", vm.uiState.value.errorMessage)
    }

    @Test fun save_with_nothing_to_save_says_so() = runTest {
        val vm = vm()
        advanceUntilIdle()
        vm.saveProject()
        assertEquals("res:${com.kreativekoala.vibecoder.R.string.err_save_project}", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isSaving)
    }
}
