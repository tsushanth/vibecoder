package com.kreativekoala.vibecoder.badstate

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import com.kreativekoala.badstate.testing.BadState
import com.kreativekoala.badstate.testing.BadStateMatrix
import com.kreativekoala.badstate.testing.BadStateSubject
import com.kreativekoala.badstate.testing.Failures
import com.kreativekoala.badstate.testing.RobolectricBadStates
import com.kreativekoala.badstate.testing.Visible
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.local.GoneProjects
import com.kreativekoala.vibecoder.data.local.UserPreferences
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.remote.SseHttpErrors
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.BuildModes
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.data.repository.SlidesFormat
import com.kreativekoala.vibecoder.data.repository.SlidesRepository
import com.kreativekoala.vibecoder.data.repository.SubscriptionRepository
import com.kreativekoala.vibecoder.data.repository.TemplateRepository
import com.kreativekoala.vibecoder.ui.apps.AppsUiState
import com.kreativekoala.vibecoder.ui.apps.AppsViewModel
import com.kreativekoala.vibecoder.ui.apps.ProjectDetailUiState
import com.kreativekoala.vibecoder.ui.apps.ProjectDetailViewModel
import com.kreativekoala.vibecoder.ui.apps.loadProblemText
import com.kreativekoala.vibecoder.ui.apps.slides.SlidesController
import com.kreativekoala.vibecoder.ui.apps.slides.SlidesState
import com.kreativekoala.vibecoder.ui.apps.slides.resultText
import com.kreativekoala.vibecoder.ui.create.ChatStage
import com.kreativekoala.vibecoder.ui.create.CreateUiState
import com.kreativekoala.vibecoder.ui.create.CreateViewModel
import com.kreativekoala.vibecoder.ui.create.FakePrefs
import com.kreativekoala.vibecoder.ui.create.notifyButtonTap
import com.kreativekoala.vibecoder.ui.create.readyTitle
import com.kreativekoala.vibecoder.ui.create.startNewLabel
import com.kreativekoala.vibecoder.util.FailureText
import com.kreativekoala.vibecoder.util.NotificationHelper
import com.kreativekoala.vibecoder.util.TapFeedback
import io.mockk.Runs
import io.mockk.coEvery
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.mockkObject
import io.mockk.unmockkAll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import retrofit2.HttpException
import retrofit2.Response
import java.io.ByteArrayOutputStream
import java.util.concurrent.CancellationException

/**
 * RatingKit-Android's bad-state matrix (release-process item 7) on VibeBuild's key screens: the app list, the builder chat,
 * the project page with its preview, the deleted-app snackbar, the deck buttons, and links / settings that leave the app.
 * Each bad state (offline, permission refused for good, no app for the link, empty, expired session, cancelled, restart) must
 * end in something the person SEES, in words (never "HTTP 500" or "Unable to resolve host"), never a silent no-op.
 *
 * Real view models and real English strings (Robolectric resources). "What the person sees" is read from UI state the way the
 * screen draws it (AppsScreen, ProjectDetailScreen, BuildChat, SlidesSection, the app-wide snackbar).
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class KeyScreensBadStateTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private fun str(id: Int) = app.getString(id)

    private fun http(status: Int, body: String = "{}"): HttpException = HttpException(Response.error<Any>(status, body.toResponseBody()))

    /** The throwable a repository call throws in [state]: retrofit's own HttpException for server answers. */
    private fun thrown(state: BadState): Throwable? = when (state) {
        BadState.OFFLINE -> Failures.offline()
        BadState.ERROR -> http(500)
        BadState.SESSION_EXPIRED -> http(401)
        BadState.CANCELLED -> CancellationException("Job was cancelled")
        else -> null
    }

    /** A view-model context: real strings, in-memory preferences (as the other view-model tests use). */
    private fun vmContext(prefs: MutableMap<String, FakePrefs> = mutableMapOf()): Context = mockk<Context>(relaxed = true).also { c ->
        every { c.getString(any<Int>()) } answers { app.getString(firstArg<Int>()) }
        every { c.getString(any<Int>(), *anyVararg()) } answers {
            val args = invocation.args.drop(1).flatMap { a -> if (a is Array<*>) a.toList() else listOf(a) }.filterNotNull().toTypedArray()
            app.getString(firstArg<Int>(), *args)
        }
        every { c.getSharedPreferences(any(), any()) } answers { prefs.getOrPut(firstArg()) { FakePrefs() } }
        every { c.cacheDir } returns app.cacheDir
        every { c.packageName } returns app.packageName
    }

    private fun auth(signedIn: Boolean = true) = mockk<AuthRepository>(relaxed = true).also {
        every { it.currentUser } returns if (signedIn) AuthUser("u1", "a@b.c", "Ann", null) else null
    }

    private fun main(dispatcher: TestDispatcher = UnconfinedTestDispatcher()): TestDispatcher = dispatcher.also { Dispatchers.setMain(it) }

    @Before fun setUp() {
        GoneProjects.clear()
        RobolectricBadStates.reset()
        mockkObject(NotificationHelper)
        every { NotificationHelper.showGenerationComplete(any(), any(), any(), any(), any()) } just Runs
    }

    @After fun tearDown() {
        unmockkAll()
        Dispatchers.resetMain()
        GoneProjects.clear()
        RobolectricBadStates.reset()
    }

    // ---------------------------------------------------------------- app list (Apps tab)

    /** As AppsScreen draws it: spinner, full-screen error with Retry, "No apps yet", the list, and a snackbar over the list. */
    private fun appsSeen(s: AppsUiState?): List<Visible> {
        s ?: return emptyList()
        val out = mutableListOf<Visible>()
        when {
            s.isLoading -> out += Visible.Screen("loading")
            s.projects.isEmpty() && s.errorMessage != null -> out += Visible.Message(s.errorMessage!!, listOf(str(R.string.retry)))
            s.projects.isEmpty() -> out += Visible.Screen(str(R.string.apps_empty_title))
            else -> out += Visible.Screen("apps: " + s.projects.joinToString { it.title })
        }
        if (s.projects.isNotEmpty() && s.errorMessage != null) out += Visible.Message(s.errorMessage!!)
        return out
    }

    @Test fun app_list_load() {
        BadStateMatrix {
            object : BadStateSubject {
                val projects = mockk<ProjectRepository>(relaxed = true)
                var vm: AppsViewModel? = null
                override fun arrange(state: BadState): Boolean {
                    main()
                    when (state) {
                        BadState.EMPTY -> coEvery { projects.getMyProjects("u1") } returns emptyList()
                        BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED, BadState.CANCELLED ->
                            coEvery { projects.getMyProjects("u1") } throws thrown(state)!!
                        else -> return false
                    }
                    return true
                }
                override fun act() { vm = AppsViewModel(vmContext(), projects, auth()) }
                override fun visible() = appsSeen(vm?.uiState?.value)
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR, BadState.EMPTY, BadState.SESSION_EXPIRED, BadState.CANCELLED)
    }

    @Test fun app_list_delete() {
        val kept = Project(id = "p1", title = "Todo", status = "ready")
        BadStateMatrix {
            object : BadStateSubject {
                val projects = mockk<ProjectRepository>(relaxed = true)
                lateinit var vm: AppsViewModel
                override fun arrange(state: BadState): Boolean {
                    val e = thrown(state) ?: return false
                    main()
                    coEvery { projects.getMyProjects("u1") } returns listOf(kept)
                    coEvery { projects.deleteProject("p1", "u1") } throws e
                    vm = AppsViewModel(vmContext(), projects, auth())
                    return true
                }
                override fun act() = vm.deleteProject("p1")
                override fun visible() = appsSeen(vm.uiState.value)
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED, BadState.CANCELLED)
    }

    // ---------------------------------------------------------------- project page + preview

    /** As ProjectDetailScreen draws it: spinner, the in-place "no app" panel (Retry or Back), the error dialog. */
    private fun detailSeen(s: ProjectDetailUiState): List<Visible> {
        val out = mutableListOf<Visible>()
        if (s.isLoading || s.isLoadingPreview) out += Visible.Screen("loading")
        val problem = s.loadProblem
        if (s.project == null && problem != null) {
            val action = if (problem == com.kreativekoala.vibecoder.ui.apps.ProjectLoadProblem.FAILED) R.string.retry else R.string.back
            out += Visible.Message(str(loadProblemText(problem)), listOf(str(action)))
        }
        s.project?.let { out += Visible.Screen("app: ${it.title}") }
        s.errorMessage?.let { out += Visible.Message(it) }
        return out
    }

    private fun detailVm(projects: ProjectRepository, signedIn: Boolean = true) =
        ProjectDetailViewModel(vmContext(), projects, auth(signedIn), mockk<DeployRepository>(relaxed = true), mockk(relaxed = true), mockk(relaxed = true))

    @Test fun project_page_load() {
        BadStateMatrix {
            object : BadStateSubject {
                val projects = mockk<ProjectRepository>(relaxed = true)
                lateinit var vm: ProjectDetailViewModel
                override fun arrange(state: BadState): Boolean {
                    main()
                    when (state) {
                        BadState.EMPTY -> coEvery { projects.getProject("p1") } returns null // deleted: "isn't available any more"
                        BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED, BadState.CANCELLED ->
                            coEvery { projects.getProject("p1") } throws thrown(state)!!
                        else -> return false
                    }
                    vm = detailVm(projects)
                    return true
                }
                override fun act() = vm.loadProject("p1")
                override fun visible() = detailSeen(vm.uiState.value)
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR, BadState.EMPTY, BadState.SESSION_EXPIRED, BadState.CANCELLED)
    }

    @Test fun project_page_reload_with_the_app_on_screen() {
        BadStateMatrix {
            object : BadStateSubject {
                val projects = mockk<ProjectRepository>(relaxed = true)
                lateinit var vm: ProjectDetailViewModel
                override fun arrange(state: BadState): Boolean {
                    val e = thrown(state) ?: return false
                    if (state == BadState.CANCELLED || state == BadState.SESSION_EXPIRED) return false
                    main()
                    coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "Todo", status = "ready")
                    vm = detailVm(projects)
                    vm.loadProject("p1")
                    coEvery { projects.getProject("p1") } throws e
                    return true
                }
                override fun act() = vm.loadProject("p1")
                override fun visible() = detailSeen(vm.uiState.value)
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR)
    }

    @Test fun preview_after_the_session_ended_says_sign_in() {
        BadStateMatrix {
            object : BadStateSubject {
                val projects = mockk<ProjectRepository>(relaxed = true)
                lateinit var vm: ProjectDetailViewModel
                override fun arrange(state: BadState): Boolean {
                    if (state != BadState.SESSION_EXPIRED) return false
                    main()
                    coEvery { projects.getProject("p1") } returns Project(id = "p1", title = "Todo", status = "ready")
                    val a = auth()
                    vm = ProjectDetailViewModel(vmContext(), projects, a, mockk(relaxed = true), mockk(relaxed = true), mockk(relaxed = true))
                    vm.loadProject("p1")
                    every { a.currentUser } returns null
                    return true
                }
                override fun act() = vm.loadPreview()
                override fun visible() = detailSeen(vm.uiState.value)
            }
        }.assertAll(BadState.SESSION_EXPIRED)
    }

    // ---------------------------------------------------------------- builder chat (Create tab), deleted-app snackbar, restart

    private inner class CreateRig(
        val prefs: MutableMap<String, FakePrefs> = mutableMapOf(),
        signedIn: Boolean = true,
        outputKind: String = "app",
    ) {
        val dispatcher = main(StandardTestDispatcher())
        val projects = mockk<ProjectRepository>(relaxed = true)
        val auth = auth(signedIn)
        val userPrefs = mockk<UserPreferences>(relaxed = true)
        val templates = mockk<TemplateRepository>(relaxed = true)

        init {
            every { templates.all() } returns emptyList()
            every { projects.deletedIds } returns MutableStateFlow(emptySet())
            every { userPrefs.pendingGenerationPrompt } returns flowOf(null)
            every { userPrefs.pendingGenerationTime } returns flowOf(null)
            coEvery { userPrefs.createDraft(any()) } returns null
            coEvery { projects.getSuggestions() } returns emptyList()
            coEvery { projects.getProject(any()) } answers { Project(id = firstArg(), title = "T", previewUrl = "https://preview/x", status = "ready") }
            // a finished build saved before the app was closed (the chat snapshot CreateViewModel writes)
            prefs.getOrPut("chat_snapshot") { FakePrefs() }.map.putAll(
                mapOf("stage" to "Ready", "userId" to "u1", "projectId" to "p1", "prompt" to "a todo app", "outputKind" to outputKind)
            )
        }

        /** A new view model = the app opened again. */
        fun open(): CreateViewModel = CreateViewModel(
            vmContext(prefs), projects, auth, mockk<SubscriptionRepository>(relaxed = true), mockk<DeployRepository>(relaxed = true),
            userPrefs, templates, mockk<BuildModes>(relaxed = true)
        ).also { idle() }

        fun idle() = dispatcher.scheduler.advanceUntilIdle()
    }

    /** As BuildChat + the app-wide GoneAppSnackbar draw it. */
    private fun createSeen(s: CreateUiState): List<Visible> {
        val out = mutableListOf<Visible>()
        if (s.isTweaking) out += Visible.Screen("loading: ${s.tweakPhase}")
        if (s.chatStage == ChatStage.Ready) out += Visible.Screen(str(readyTitle(s)))
        s.errorMessage?.let { out += Visible.Message(it) }
        if (GoneProjects.notice.value) out += Visible.Message(str(R.string.app_deleted_change_not_made))
        return out
    }

    @Test fun builder_chat_change() {
        BadStateMatrix {
            object : BadStateSubject {
                lateinit var rig: CreateRig
                lateinit var vm: CreateViewModel
                override fun arrange(state: BadState): Boolean {
                    rig = CreateRig()
                    val events: kotlinx.coroutines.flow.Flow<SseEvent> = when (state) {
                        // a refused request comes back as a stream error carrying the status (SseStreamReader)
                        BadState.ERROR -> flowOf(SseEvent.Error(SseHttpErrors.message(500, """{"error":"Failed to apply tweak"}"""), httpStatus = 500))
                        BadState.SESSION_EXPIRED -> flowOf(SseEvent.Error(SseHttpErrors.message(401, """{"error":"Unauthorized"}"""), httpStatus = 401))
                        // offline: what SseStreamReader sends for a host that cannot be reached
                        BadState.OFFLINE -> flowOf(SseEvent.Error(FailureText.reason(app, Failures.offline())))
                        BadState.CANCELLED -> flow { throw CancellationException("Job was cancelled") }
                        else -> return false
                    }
                    every { rig.projects.tweak(any(), any(), any(), any(), any(), any()) } returns events
                    vm = rig.open()
                    assertEquals(ChatStage.Ready, vm.uiState.value.chatStage)
                    return true
                }
                override fun act() { vm.tweakProject("make it blue"); rig.idle() }
                override fun visible() = createSeen(vm.uiState.value)
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED, BadState.CANCELLED)
    }

    @Test fun builder_chat_change_thrown_failures_are_in_words() {
        BadStateMatrix {
            object : BadStateSubject {
                lateinit var rig: CreateRig
                lateinit var vm: CreateViewModel
                override fun arrange(state: BadState): Boolean {
                    val e = thrown(state) ?: return false
                    if (state == BadState.CANCELLED) return false
                    rig = CreateRig()
                    every { rig.projects.tweak(any(), any(), any(), any(), any(), any()) } returns flow { throw e }
                    vm = rig.open()
                    return true
                }
                override fun act() { vm.tweakProject("make it blue"); rig.idle() }
                override fun visible() = createSeen(vm.uiState.value)
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED)
    }

    @Test fun builder_chat_change_when_signed_out_says_sign_in() {
        val rig = CreateRig(signedIn = false)
        val vm = rig.open()
        val before = createSeen(vm.uiState.value)
        vm.tweakProject("make it blue"); rig.idle()
        val added = createSeen(vm.uiState.value) - before.toSet()
        assertEquals(listOf(Visible.Message(str(R.string.err_sign_in_tweak))), added)
    }

    @Test fun a_change_to_an_app_deleted_elsewhere_shows_the_snackbar_and_a_blank_composer() {
        val rig = CreateRig()
        every { rig.projects.tweak(any(), any(), any(), any(), any(), any()) } returns
            flowOf(SseEvent.Error(SseHttpErrors.message(404, """{"error":"Project not found"}"""), httpStatus = 404))
        val vm = rig.open()
        vm.tweakProject("make it blue"); rig.idle()
        val seen = createSeen(vm.uiState.value)
        assertTrue(seen.toString(), Visible.Message(str(R.string.app_deleted_change_not_made)) in seen)
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        seen.forEach { assertEquals(null, BadStateMatrix.rawText(it)) }
    }

    /** The deck wording bug came back after a restart (2.8.21): a finished deck must still read as a deck when reopened. */
    @Test fun restart_keeps_the_deck_wording() {
        val prefs = mutableMapOf<String, FakePrefs>()
        val deck = CreateRig(prefs, outputKind = "slides").open().uiState.value
        assertEquals(ChatStage.Ready, deck.chatStage)
        assertEquals("Your slides are ready", str(readyTitle(deck)))
        assertEquals(str(R.string.slides_start_new), str(startNewLabel(deck)))
        assertFalse(createSeen(deck).any { it is Visible.Screen && it.description == str(R.string.build_chat_ready_title) })

        val appState = CreateRig(mutableMapOf(), outputKind = "app").open().uiState.value
        assertEquals(str(R.string.build_chat_ready_title), str(readyTitle(appState)))
    }

    @Test fun restart_after_an_app_was_deleted_drops_the_chat_instead_of_showing_a_dead_app() {
        val rig = CreateRig()
        coEvery { rig.projects.getProject("p1") } throws http(404)
        val vm = rig.open()
        assertEquals(ChatStage.Idle, vm.uiState.value.chatStage)
        assertTrue(rig.prefs["chat_snapshot"]!!.map.isEmpty())
    }

    // ---------------------------------------------------------------- deck buttons (Present / PowerPoint / PDF)

    private fun slidesSeen(s: SlidesState, toast: List<Visible>): List<Visible> {
        val out = toast.toMutableList()
        if (s.saving != null) out += Visible.Screen("loading: ${str(R.string.code_downloading)}")
        s.result?.let { out += Visible.Message(str(resultText(it))) }
        return out
    }

    @Test fun deck_download() {
        BadStateMatrix {
            object : BadStateSubject {
                val api = mockk<VibeBuildApi>(relaxed = true)
                val scope = CoroutineScope(UnconfinedTestDispatcher())
                val c = SlidesController(SlidesRepository(api), scope) { true }
                var toast = emptyList<Visible>()
                lateinit var tap: () -> Unit
                override fun arrange(state: BadState): Boolean {
                    RobolectricBadStates.reset()
                    val save = { c.download("p1", SlidesFormat.PPTX) { ByteArrayOutputStream() } }
                    tap = when (state) {
                        BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED -> {
                            coEvery { api.downloadSlidesPptx("p1") } throws thrown(state)!!
                            save
                        }
                        // no system "save as" app on the phone
                        BadState.NO_HANDLER_APP -> { { TapFeedback.launchPicker(app, "slides_pptx") { throw ActivityNotFoundException() } } }
                        // the person backed out of the save dialog: the launcher answers null and nothing is saved or said
                        BadState.CANCELLED -> { { /* uri == null: SlidesSection does not call saveTo */ } }
                        else -> return false
                    }
                    return true
                }
                override fun act() {
                    tap()
                    // the repository copies on Dispatchers.IO: wait for the answer
                    val until = System.currentTimeMillis() + 5_000
                    while (c.state.value.saving != null && System.currentTimeMillis() < until) Thread.sleep(10)
                }
                override fun visible(): List<Visible> {
                    toast = RobolectricBadStates.seen()
                    return slidesSeen(c.state.value, toast)
                }
            }
        }.assertAll(BadState.OFFLINE, BadState.ERROR, BadState.SESSION_EXPIRED, BadState.NO_HANDLER_APP, BadState.CANCELLED)
    }

    // ---------------------------------------------------------------- links and settings that leave the app

    @Test fun links_and_the_notification_permission() {
        BadStateMatrix {
            object : BadStateSubject {
                lateinit var tap: () -> Unit
                override fun arrange(state: BadState): Boolean {
                    RobolectricBadStates.reset()
                    tap = when (state) {
                        // "Open" on a live custom domain / "Open live app": no browser on the phone
                        BadState.NO_HANDLER_APP -> {
                            RobolectricBadStates.noHandlerApps();
                            { TapFeedback.openUrl(app, "https://shop.example.com", "custom_domain_open") }
                        }
                        // "Notify me" after the notification permission was refused for good: the app's notification settings
                        BadState.PERMISSION_DENIED_FOREVER -> {
                            RobolectricBadStates.denyForever("android.permission.POST_NOTIFICATIONS");
                            { notifyButtonTap(app, askedBefore = true, canExplain = false, ask = { error("asking again does nothing") }) }
                        }
                        else -> return false
                    }
                    return true
                }
                override fun act() = tap()
                override fun visible() = RobolectricBadStates.seen()
            }
        }.assertAll(BadState.NO_HANDLER_APP, BadState.PERMISSION_DENIED_FOREVER)
    }

    @Test fun notification_settings_missing_after_a_refusal_for_good_still_says_where_to_go() {
        RobolectricBadStates.noHandlerApps()
        notifyButtonTap(app, askedBefore = true, canExplain = false, ask = { error("asking again does nothing") })
        val seen = RobolectricBadStates.seen()
        assertEquals(listOf(Visible.Message(str(R.string.tap_no_settings))), seen)
        assertTrue(seen.single().let { it is Visible.Message && "Settings" in it.text })
    }

    // ---------------------------------------------------------------- the words themselves

    @Test fun failure_reasons_are_sentences_never_codes() {
        for (e in listOf(Failures.offline(), Failures.timeout(), http(500), http(401), http(409), IllegalStateException("No bundle"), Exception())) {
            val text = FailureText.reason(app, e)
            assertEquals("$e -> $text", null, BadStateMatrix.rawText(Visible.Message(text)))
        }
        assertEquals(str(R.string.app_data_error_network), FailureText.reason(app, Failures.offline()))
        assertEquals(str(R.string.err_sign_in_changes), FailureText.reason(app, http(401)))
        assertEquals(str(R.string.app_data_error_other), FailureText.reason(app, http(500)))
    }
}
