package com.kreativekoala.vibecoder.ui.create

import com.kreativekoala.vibecoder.data.local.SentChange
import com.kreativekoala.vibecoder.data.local.UnsentTweak
import com.kreativekoala.vibecoder.data.repository.ChangeNews
import com.kreativekoala.vibecoder.util.ServerProgressText
import com.kreativekoala.vibecoder.util.BuildStages
import com.kreativekoala.vibecoder.util.appString
import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.ui.paywall.GenerationLimit
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.AnswerRequest
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.NextStepItem
import com.kreativekoala.vibecoder.data.model.NextStepsParser
import com.kreativekoala.vibecoder.data.model.OpenAnswer
import com.kreativekoala.vibecoder.data.model.OpenAnswerPlan
import com.kreativekoala.vibecoder.data.model.OpenQuestion
import com.kreativekoala.vibecoder.data.model.OpenQuestionsParser
import com.kreativekoala.vibecoder.data.model.SelfTestList
import com.kreativekoala.vibecoder.data.model.SelfTestParser
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.data.model.BuildPlan
import com.kreativekoala.vibecoder.data.model.BuildQuestion
import com.kreativekoala.vibecoder.data.remote.SseHttpErrors
import com.kreativekoala.vibecoder.lifecycle.Moment
import com.kreativekoala.vibecoder.lifecycle.RiskPrompts
import com.kreativekoala.vibecoder.data.model.ProgressEvent
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.model.Suggestion
import com.kreativekoala.vibecoder.util.AppLanguage
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.local.UserPreferences
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.DeployRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.data.repository.SubscriptionRepository
import com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper
import com.kreativekoala.vibecoder.util.NotificationHelper
import com.kreativekoala.vibecoder.data.model.OwnerLink
import com.kreativekoala.vibecoder.ui.nextstep.NextStep
import com.kreativekoala.vibecoder.ui.nextstep.NextStepPrefs
import com.kreativekoala.vibecoder.ui.nextstep.NextStepSubdomain
import com.kreativekoala.vibecoder.ui.publish.BuildLimitsLine
import kotlinx.coroutines.flow.first
import com.kreativekoala.vibecoder.util.ZipExtractor
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import javax.inject.Inject

private const val KEY_TURNS = "turns"
/** The version chip's count (the length of the version history), kept so it survives Android closing the app. */
private const val KEY_VERSIONS = "versions"
private const val KEY_OUTPUT_KIND = "outputKind"
/** `via` of a change that answers an open question. */
const val OPEN_QUESTION_VIA = "open_question"
private const val DRAFT_SAVE_DELAY_MS = 500L

enum class ChatStage { Idle, Planning, PlanReady, Building, Question, Answered, Ready, Failed }

/**
 * A follow-up in the chat thread. `done` = null while running, true/false when finished. [reply] is set when it was a question
 * that was answered in words (nothing changed); [notes] is what the builder said about a change.
 */
data class TweakTurn(
    val text: String,
    val done: Boolean? = null,
    val reply: String? = null,
    val notes: BuildNotes? = null,
    val sentAtMs: Long = 0L,
    /** Suggested next changes the server sent with this change (not kept when the app is closed). */
    val nextSteps: List<NextStepItem> = emptyList()
) {
    /** Whether this turn made a new version of the app. */
    val changedApp: Boolean get() = done == true && reply == null && notes?.unchanged != true
}

data class CreateUiState(
    val isGenerating: Boolean = false,
    val buildPhase: String = "",
    /** The build's real stage ([BuildStages]); "working" until the server names one. */
    val buildStage: String = BuildStages.WORKING,
    val buildRepaired: Boolean = false,
    val buildDetail: String = "",
    val progressPercent: Double = 0.0,
    val simulatedProgress: Double = 0.0,
    val estimatedSecondsRemaining: Int = 0,
    val errorMessage: String? = null,
    /** The error is only that the description has links, which [CreateViewModel.stripUrlsAndStart] can take out. */
    val urlBlocked: Boolean = false,
    val bundleDir: File? = null,
    val bundleBase64: String? = null,
    val showPreview: Boolean = false,
    val isSaving: Boolean = false,
    val savedProjectId: String? = null,
    val suggestions: List<Suggestion> = emptyList(),
    val prompt: String = "",
    /** The last edit did not fit the box ([PromptLimit]): say so. */
    val promptCut: Boolean = false,
    val referenceImageBase64: String? = null,
    val isDeploying: Boolean = false,
    val deployedUrl: String? = null,
    /** Builds left today and the day's limit (GET api/me/build-limits); null hides the line. */
    val buildsLeft: com.kreativekoala.vibecoder.ui.publish.BuildLimitsLine.Left? = null,
    /** [deployedUrl] as the creator should open it (not counted as a visit). */
    val ownerOpenUrl: String? = null,
    val showDeployDialog: Boolean = false,
    val isLoadingSuggestions: Boolean = false,
    val isTweaking: Boolean = false,
    val tweakPhase: String = "",
    /** The words of a change that did not go through, to put back in the change box. */
    val tweakDraft: String? = null,
    val feedbackSent: String? = null,
    val versionNumber: Int = 0,
    /** A finished build (activation), change or publish waiting to be shown on its result screen (see EnjoyMoment). */
    val pendingEnjoy: com.kreativekoala.vibecoder.util.EnjoyMoment.Pending? = null,
    // ---- Chat build thread (state lives here so it survives tab switches) ----
    val chatStage: ChatStage = ChatStage.Idle,
    val chatPrompt: String = "",
    val chatImageBase64: String? = null,
    val buildPlan: BuildPlan? = null,
    val buildProjectId: String? = null,
    val buildStartedAtMs: Long = 0L,
    val buildFinishedAtMs: Long? = null,
    val buildEvents: List<ProgressEvent> = emptyList(),
    val buildFailure: String? = null,
    /** Set in [ChatStage.Question]: the build came back asking what to build. */
    val buildQuestion: BuildQuestion? = null,
    val isAnswering: Boolean = false,
    val answerError: String? = null,
    /** Set in [ChatStage.Answered]: the message was answered in words and nothing was built. */
    val chatReply: String? = null,
    /** What the builder said about the build shown in [ChatStage.Ready]. */
    val buildNotes: BuildNotes? = null,
    /** What the build server tried on the build shown in [ChatStage.Ready]: null when the server sent no list. Not kept across a restart. */
    val buildSelfTest: SelfTestList? = null,
    /** The server's suggested next changes for the build shown in [ChatStage.Ready]; empty when it sent none (then the static ideas show). */
    val buildNextSteps: List<NextStepItem> = emptyList(),
    /** Choices the build made with a recommended default (shown in [ChatStage.Ready]); another answer is a follow-up change. */
    val openQuestions: List<OpenQuestion> = emptyList(),
    /** An answer to an open question that could not be kept or added: say so. */
    val openAnswerFailed: Boolean = false,
    /** What the last change came back with, for the preview screen (the chat thread keeps its own in [tweakTurns]). */
    val tweakOutcome: TweakOutcome? = null,
    val previewUrl: String? = null,
    val tweakTurns: List<TweakTurn> = emptyList(),
    val showSystemBusyDialog: Boolean = false,
    /** True when the user attempted generation past the free limit. Triggers a
     * non-dismissible paywall inside CreateScreen until they subscribe. */
    val showHardPaywall: Boolean = false,
    /** Curated starter templates bundled in the app — same 30 lessons the
     *  iOS catalog ships. Tapping one fills `prompt` with its description. */
    val templates: List<com.kreativekoala.vibecoder.data.model.Template> = emptyList(),
    /** Build modes the server offers (GET api/projects/modes); both off = the Create screen exactly as before. */
    val modes: com.kreativekoala.vibecoder.data.repository.Modes = com.kreativekoala.vibecoder.data.repository.Modes.OFF,
    /** "Slides" is picked on the Create screen (only while [modes] offers slides). */
    val slidesMode: Boolean = false,
    /** The attached document for the next build (only while [modes] offers it). */
    val sourceDoc: com.kreativekoala.vibecoder.data.model.SourceDoc? = null,
    /** The build in the thread is a deck / carries a document (kept so "Edit prompt" puts them back). */
    val chatSlides: Boolean = false,
    val chatSourceDoc: com.kreativekoala.vibecoder.data.model.SourceDoc? = null,
    /** "Dashboard" is picked on the Create screen (only while [modes] offers dataDash), and the spreadsheet it is built from. */
    val dashMode: Boolean = false,
    val dataFile: com.kreativekoala.vibecoder.data.model.DataFile? = null,
    /** The build in the thread is a dashboard, and its spreadsheet (kept so "Edit prompt" puts them back). */
    val chatDash: Boolean = false,
    val chatDataFile: com.kreativekoala.vibecoder.data.model.DataFile? = null,
)

@HiltViewModel
class CreateViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val projectRepository: ProjectRepository,
    private val authRepository: AuthRepository,
    private val subscriptionRepository: SubscriptionRepository,
    private val deployRepository: DeployRepository,
    private val userPreferences: UserPreferences,
    private val templateRepository: com.kreativekoala.vibecoder.data.repository.TemplateRepository,
    private val buildModes: com.kreativekoala.vibecoder.data.repository.BuildModes,
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        CreateUiState(templates = templateRepository.all())
    )
    val uiState: StateFlow<CreateUiState> = _uiState.asStateFlow()

    /** The version chip on the preview right after a build: the same history and restore as on the project page. */
    val versionHistory = com.kreativekoala.vibecoder.ui.preview.VersionHistoryController(
        scope = viewModelScope,
        fetch = { projectRepository.getVersions(it) },
        revert = { projectId, sha ->
            val userId = authRepository.currentUser?.uid
            if (userId == null) null else projectRepository.revertToVersion(projectId, sha, userId).takeIf { it.success }?.bundle
        },
        onRestored = { bundle, count ->
            val dir = withContext(Dispatchers.IO) { ZipExtractor.extractBundle(base64Bundle = bundle, cacheDir = appContext.cacheDir) }
            _uiState.update { it.copy(bundleDir = dir, bundleBase64 = bundle) }
            setVersionCount(count)
        },
        // the list just shown is the truth: the chip says the same number
        onLoaded = { count -> setVersionCount(count) }
    )

    /**
     * The chip counts the versions in the history list (GET versions), the same list the chip opens, not the changes made since the
     * build: the two used to disagree (2.8.2 showed v2 over a list of 3) and the count went back to 0 when Android closed the app.
     * Kept in the chat snapshot while a build is on screen.
     */
    private fun setVersionCount(count: Int) {
        _uiState.update { it.copy(versionNumber = count) }
        if (snapshotPrefs.getString("stage", null) == ChatStage.Ready.name) snapshotPrefs.edit().putInt(KEY_VERSIONS, count).apply()
    }

    private var versionCountJob: Job? = null

    /**
     * Asks the server for the history's length. [atLeast]: just after a change the new version may not be listed yet. While the chip
     * shows no version (right after a first build the code repo is made a moment later), an empty history is asked again a few times.
     */
    private fun refreshVersionCount(projectId: String, atLeast: Int = 0) {
        versionCountJob?.cancel()
        val retries = if (_uiState.value.versionNumber == 0) com.kreativekoala.vibecoder.ui.preview.VERSION_COUNT_RETRY_DELAYS_MS else emptyList()
        versionCountJob = viewModelScope.launch {
            val n = try {
                com.kreativekoala.vibecoder.ui.preview.readVersionCount(retries) {
                    if (_uiState.value.savedProjectId != projectId) throw CancellationException("left the project")
                    projectRepository.getVersions(projectId).size
                }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { return@launch }
            if (n == 0 || _uiState.value.savedProjectId != projectId) return@launch // no history (or not there right now): keep what is shown
            setVersionCount(maxOf(n, atLeast))
        }
    }

    /** Fills the prompt with the template's description and lets the user
     *  tweak before tapping Generate. We deliberately don't auto-start
     *  generation — the template is an idea seed, not a one-tap action. */
    fun selectTemplate(template: com.kreativekoala.vibecoder.data.model.Template) {
        com.kreativekoala.vibecoder.analytics.ActivationSteps.tap(com.kreativekoala.vibecoder.analytics.ActivationSteps.STARTER_TAP)
        updatePrompt(template.description)
    }

    private var generationJob: Job? = null

    // Offline fallback only (English). When online the server sends the ideas in the app language (see AppLanguage).
    private val allSuggestions = listOf(
        Suggestion("Portfolio Site", "Build a personal portfolio website with a dark theme, animated hero section, project gallery with hover effects, skills section, and a working contact form"),
        Suggestion("Task Manager", "Build a Kanban-style task manager with drag and drop columns (To Do, In Progress, Done), ability to add/edit/delete tasks, priority labels, and local storage persistence"),
        Suggestion("E-Commerce Store", "Build a modern e-commerce product page with image gallery, size selector, add to cart button, customer reviews section, and a responsive mobile layout"),
        Suggestion("Analytics Dashboard", "Build an analytics dashboard with sidebar navigation, chart cards showing revenue/users/orders metrics, a data table with sorting, and a dark professional theme"),
        Suggestion("Restaurant Menu", "Build a restaurant website with a hero image, interactive menu with categories and filtering, reservation form, photo gallery, and Google Maps embed placeholder"),
        Suggestion("Quiz Game", "Build an interactive quiz game with multiple choice questions, score tracking, timer, progress bar, results screen with share button, and colorful animations"),
        Suggestion("Recipe Finder", "Build a recipe search app with ingredient-based filtering, step-by-step cooking instructions, save favorites, and a warm kitchen-themed design"),
        Suggestion("Weather Dashboard", "Build a weather app that shows current conditions and 5-day forecast with temperature, humidity, wind speed, weather icons, and a clean card layout"),
        Suggestion("Habit Tracker", "Build a habit tracking app where each habit grows a virtual plant based on consistency, with streak counters, weekly progress charts, and a garden aesthetic"),
        Suggestion("Mood Journal", "Build a mood tracking journal where users log daily emotions with color-coded entries, write reflections, view mood trends over time, and export their history"),
        Suggestion("Pomodoro Timer", "Build a Pomodoro productivity timer with customizable work/break intervals, session counter, task list integration, ambient sounds, and a minimal focused design"),
        Suggestion("Budget Planner", "Build a personal budget planner with income and expense tracking, category breakdowns with pie charts, monthly summaries, savings goals, and a clean modern UI"),
        Suggestion("Flashcard App", "Build a spaced repetition flashcard app with deck creation, flip animations, difficulty rating, progress tracking, and a study streak counter"),
        Suggestion("Music Player", "Build a music player UI with album art display, playback controls, playlist management, equalizer visualization, and a sleek dark gradient theme"),
        Suggestion("Travel Planner", "Build a trip planning app with destination search, itinerary builder with drag-and-drop days, packing checklist, budget tracker, and a map-themed design"),
        Suggestion("Fitness Logger", "Build a workout tracker with exercise library, set/rep logging, progress charts, personal records, rest timer, and an energetic sports-themed design"),
        Suggestion("Landing Page", "Build a SaaS landing page with animated hero, feature cards, pricing table, testimonial carousel, FAQ accordion, and a call-to-action with email signup"),
        Suggestion("Chat Interface", "Build a real-time chat interface with message bubbles, typing indicators, emoji picker, file attachment previews, and a clean WhatsApp-inspired design"),
        Suggestion("Notes App", "Build a markdown notes app with sidebar navigation, rich text editing, tag-based organization, search functionality, and a Notion-inspired minimal design"),
        Suggestion("Photo Gallery", "Build a photo gallery with masonry grid layout, lightbox viewer, album organization, drag-and-drop upload, and smooth transition animations"),
        Suggestion("Booking System", "Build a service booking app with calendar date picker, time slot selection, service menu, booking confirmation, and a professional clean design"),
        Suggestion("Social Feed", "Build a social media feed with post cards, like/comment interactions, user avatars, infinite scroll, stories bar at top, and a modern Instagram-inspired layout"),
        Suggestion("Code Playground", "Build a live code editor with HTML/CSS/JS tabs, real-time preview panel, syntax highlighting, code sharing, and a VS Code-inspired dark theme"),
        Suggestion("Movie Browser", "Build a movie discovery app with trending carousel, genre filtering, movie detail cards with ratings, watchlist feature, and a Netflix-inspired dark theme"),
        Suggestion("Resume Builder", "Build a resume builder with form sections for experience, education, and skills, live preview, multiple template choices, and PDF-style export view"),
        Suggestion("Countdown Timer", "Build an event countdown app with multiple countdowns, custom background images per event, share functionality, and animated flip-clock style numbers"),
        Suggestion("Drawing Canvas", "Build a drawing app with brush tools, color picker, undo/redo, layer support, canvas resize, and the ability to save artwork as PNG"),
        Suggestion("Crypto Tracker", "Build a cryptocurrency dashboard with live price cards, sparkline charts, portfolio tracker, watchlist, price alerts setup, and a futuristic dark theme"),
        Suggestion("Survey Builder", "Build a form/survey builder with drag-and-drop question types, preview mode, response summary, and a clean Typeform-inspired design"),
        Suggestion("Podcast Player", "Build a podcast player with episode list, playback speed controls, chapter markers, queue management, and a minimal audio-focused design"),
        Suggestion("Grocery List", "Build a smart grocery list app with category grouping, quantity adjusters, check-off items, frequently bought suggestions, and a fresh produce-themed design"),
        Suggestion("Color Palette", "Build a color palette generator with random palette creation, color harmony rules, copy hex codes, save palettes, and smooth gradient previews"),
        Suggestion("Blog Platform", "Build a blog with article list, reading time estimates, tag filtering, dark/light mode toggle, and a clean Medium-inspired typography-focused design"),
        Suggestion("Meditation App", "Build a meditation timer with guided breathing animation, ambient nature sounds, session history, streak tracking, and a calming zen-inspired design"),
        Suggestion("Typing Speed", "Build a typing speed test with random text passages, live WPM counter, accuracy tracking, high score board, and a retro terminal-style design"),
        Suggestion("Event Board", "Build a community event board with event cards, date filtering, category tags, RSVP buttons, map location previews, and a vibrant poster-style design"),
        Suggestion("Invoice Maker", "Build an invoice generator with client details form, line item table, tax calculations, PDF preview, and a professional business-themed design"),
        Suggestion("Reading List", "Build a book tracking app with reading status, star ratings, notes per book, reading stats, and a warm library-themed design"),
        Suggestion("Password Gen", "Build a password generator with length slider, character type toggles, strength meter, copy button, password history, and a security-themed dark design"),
        Suggestion("Pet Dashboard", "Build a pet care tracker with feeding schedules, vet appointment calendar, medication reminders, photo gallery per pet, and a playful paw-print themed design"),
        Suggestion("Kanban Board", "Build a project management board with customizable columns, task cards with labels and due dates, drag and drop, member avatars, and a Trello-inspired design"),
        Suggestion("Language Cards", "Build a language learning flashcard app with vocabulary decks, pronunciation guide, spaced repetition, daily goals, and a colorful educational design"),
        Suggestion("Meal Planner", "Build a weekly meal planning app with drag-and-drop recipe slots, auto-generated grocery lists, nutritional summaries, and a fresh food-photography inspired design"),
        Suggestion("Pixel Art Editor", "Build a pixel art editor with grid canvas, color palette, brush and fill tools, animation frames, export as sprite sheet, and a retro 8-bit themed interface"),
        Suggestion("Expense Splitter", "Build a bill splitting app for groups with itemized expenses, equal or custom splits, running balances, settle up tracking, and a friendly social design"),
        Suggestion("Mood Playlist", "Build a mood-based playlist maker where users pick emotions from a wheel, get song suggestions with album art, create shareable playlists, and a Spotify-inspired dark UI"),
        Suggestion("Daily Standup", "Build a daily standup tracker where team members log yesterday, today, and blockers, with history view, team overview, and a clean Slack-inspired design"),
        Suggestion("Emoji Kitchen", "Build a fun emoji mixer app where users combine two emojis to create mashup designs, browse combinations, share results, and a playful colorful interface"),
        Suggestion("Plant Identifier", "Build a plant care app with a plant library, watering schedule reminders, growth photo journal, care tips, and a lush botanical green-themed design"),
        Suggestion("Debate Timer", "Build a debate/speech timer with configurable rounds, speaker tracking, bell sounds, score cards, and a professional podium-themed dark design")
    )

    private fun getRandomSuggestions(count: Int = 6): List<Suggestion> {
        return allSuggestions.shuffled().take(count)
    }

    // Must be declared before init: init calls restoreChatSnapshot(), and Kotlin initializes
    // properties in declaration order, so a later declaration would still be null there.
    private val snapshotPrefs = appContext.getSharedPreferences("chat_snapshot", Context.MODE_PRIVATE)
    private var loadedLanguage: String? = null // the language the idea chips/templates were loaded for
    private var planJob: Job? = null
    private var progressJob: Job? = null
    private var followJob: Job? = null // a change from before the app was closed
    private var draftJob: Job? = null // the pending save of the unsent description

    init {
        loadSuggestions()
        checkPendingGeneration()
        restoreChatSnapshot()
        restoreDraft()
        resumeLandingIdea()
        closeWhenDeleted()
    }

    /** The app this chat shows was deleted (from My Apps): back to a blank composer, so no change goes to an app that is gone. */
    private fun closeWhenDeleted() {
        viewModelScope.launch {
            projectRepository.deletedIds.collect { deleted ->
                val s = _uiState.value
                if (DeletedProjectPolicy.showsDeleted(s.savedProjectId, s.buildProjectId, deleted)) newChat()
            }
        }
    }

    // ---- An idea typed on the landing screen before sign-up (activation push 2026-12-27) ----

    /**
     * Builds the idea kept by the landing screen (PendingIdea), once, right after sign-in: it goes into the box and starts as if it
     * had been typed here (the same checks, plan step and build). Not while a build from before is still being followed.
     */
    private fun resumeLandingIdea() {
        if (authRepository.currentUser == null) return
        val ideas = com.kreativekoala.vibecoder.ui.landing.PendingIdea.of(appContext)
        if (!ideas.has(System.currentTimeMillis())) return
        viewModelScope.launch {
            val pendingTime = try { userPreferences.pendingGenerationTime.first()?.toLongOrNull() } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            if (LandingIdeaPolicy.buildStillFollowed(pendingTime, System.currentTimeMillis())) return@launch
            if (_uiState.value.chatStage != ChatStage.Idle) return@launch
            val idea = ideas.take(System.currentTimeMillis()) ?: return@launch
            updatePrompt(idea)
            startGeneration()
            if (_uiState.value.chatStage == ChatStage.Idle) {
                // The check refused it (e.g. a link): the idea stays in the box with the usual message.
                com.kreativekoala.vibecoder.analytics.ActivationSteps.tap(com.kreativekoala.vibecoder.analytics.ActivationSteps.IDEA_RESUME_BLOCKED)
            } else {
                com.kreativekoala.vibecoder.analytics.ActivationSteps.step(com.kreativekoala.vibecoder.analytics.ActivationSteps.IDEA_RESUMED)
            }
        }
    }

    // ---- Unsent description (survives the app being closed) ----

    /** Puts back the description that was typed and not sent, unless something is already in the box. */
    private fun restoreDraft() {
        val userId = authRepository.currentUser?.uid ?: return
        viewModelScope.launch {
            val draft = try { userPreferences.createDraft(userId) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            if (draft.isNullOrBlank()) return@launch
            _uiState.update { if (it.prompt.isNotEmpty()) it else it.copy(prompt = PromptLimit.apply("", draft).text) }
        }
    }

    /** Saved after a short pause in typing, not on every keystroke. */
    private fun saveDraftSoon(text: String) {
        val userId = authRepository.currentUser?.uid ?: return
        draftJob?.cancel()
        draftJob = viewModelScope.launch {
            delay(DRAFT_SAVE_DELAY_MS)
            try { userPreferences.saveCreateDraft(userId, text) } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w("Create", "Saving the draft failed: ${e.message}") }
        }
    }

    private fun forgetDraft() {
        draftJob?.cancel()
        viewModelScope.launch {
            try { userPreferences.clearCreateDraft() } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w("Create", "Clearing the draft failed: ${e.message}") }
        }
    }

    // ---- Chat snapshot (survives process death / activity recreation) ----

    /** Building snapshots are recovered by [checkPendingGeneration]; Question, Answered and Ready snapshots are restored here. */
    private fun saveChatSnapshot(stage: ChatStage, projectId: String?) {
        val s = _uiState.value
        snapshotPrefs.edit()
            .putString("stage", stage.name)
            .putString("userId", authRepository.currentUser?.uid)
            .putString("projectId", projectId)
            .putString("prompt", s.chatPrompt)
            .putString("planSummary", s.buildPlan?.summary)
            .putLong("startedAtMs", s.buildStartedAtMs)
            .putLong("finishedAtMs", s.buildFinishedAtMs ?: 0L)
            .putString("reply", s.chatReply)
            .putString("notesChanged", s.buildNotes?.changed)
            .putString("notesUnchecked", s.buildNotes?.unchecked)
            .putString("notesNext", s.buildNotes?.next)
            .putString(KEY_TURNS, TurnStore.write(s.tweakTurns))
            .putInt(KEY_VERSIONS, s.versionNumber)
            .putString(KEY_OUTPUT_KIND, OutputKind.of(s.chatSlides, s.chatDash).key)
            .apply()
    }

    /** First draw and restore both settle what was built here, through [OutputKind.decide]. */
    private fun CreateUiState.withKind(savedKey: String?, dir: java.io.File?): CreateUiState {
        val kind = OutputKind.decide(savedKey, dir)
        return copy(chatSlides = kind.isSlides, chatDash = kind.isDash)
    }

    /** The changes shown under a finished build outlive the app being closed, including one that is still running. */
    private fun saveTurns() {
        if (snapshotPrefs.getString("stage", null) == ChatStage.Ready.name) {
            snapshotPrefs.edit().putString(KEY_TURNS, TurnStore.write(_uiState.value.tweakTurns)).apply()
        }
    }

    private fun clearChatSnapshot() {
        snapshotPrefs.edit().clear().apply()
    }

    private fun restoreChatSnapshot() {
        val saved = snapshotPrefs.getString("stage", null)
        if (saved == ChatStage.Question.name) { restoreQuestion(); return }
        if (saved == ChatStage.Answered.name) { restoreAnswer(); return }
        if (saved != ChatStage.Ready.name) return
        val projectId = snapshotPrefs.getString("projectId", null)
        val userId = authRepository.currentUser?.uid
        if (projectId == null || userId == null || snapshotPrefs.getString("userId", null) != userId) {
            clearChatSnapshot()
            return
        }
        val prompt = snapshotPrefs.getString("prompt", "") ?: ""
        val summary = snapshotPrefs.getString("planSummary", null)
        // Snapshots written before the times were saved have none: leave the start at 0 so the timer is hidden, not wrong.
        val savedStart = snapshotPrefs.getLong("startedAtMs", 0L)
        val savedFinish = snapshotPrefs.getLong("finishedAtMs", 0L)
        val timesKnown = savedStart > 0L && savedFinish >= savedStart
        val notes = BuildNotes(
            changed = snapshotPrefs.getString("notesChanged", null),
            unchecked = snapshotPrefs.getString("notesUnchecked", null),
            next = snapshotPrefs.getString("notesNext", null)
        ).takeIf { it.hasContent }
        val turns = TurnStore.read(snapshotPrefs.getString(KEY_TURNS, null))
        val savedVersions = snapshotPrefs.getInt(KEY_VERSIONS, 0)
        val savedKind = snapshotPrefs.getString(KEY_OUTPUT_KIND, null)
        viewModelScope.launch {
            val project = try {
                projectRepository.getProject(projectId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: retrofit2.HttpException) {
                if (e.code() == 404) clearChatSnapshot()
                return@launch
            } catch (e: Exception) {
                Log.w("Create", "Restoring chat failed: ${e.message}")
                return@launch // transient (offline) — keep snapshot, stay on the composer
            }
            if (project == null) { clearChatSnapshot(); return@launch }
            // Something else (new build, pending recovery) took over while we were loading.
            if (_uiState.value.chatStage != ChatStage.Idle) return@launch
            val bundle = project.bundle?.takeIf { it.isNotBlank() }
            val dir = bundle?.let {
                try {
                    withContext(Dispatchers.IO) { ZipExtractor.extractBundle(base64Bundle = it, cacheDir = appContext.cacheDir) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.w("Create", "Bundle extract failed: ${e.message}")
                    null
                }
            }
            _uiState.update {
                if (it.chatStage != ChatStage.Idle) it else it.copy(
                    chatStage = ChatStage.Ready,
                    chatPrompt = prompt,
                    buildPlan = summary?.let { s -> BuildPlan(summary = s) },
                    buildNotes = notes,
                    tweakTurns = turns,
                    buildProjectId = projectId,
                    savedProjectId = projectId,
                    bundleDir = dir,
                    bundleBase64 = bundle,
                    previewUrl = project.previewUrl,
                    progressPercent = 100.0,
                    buildPhase = "Complete",
                    buildStartedAtMs = if (timesKnown) savedStart else 0L,
                    buildFinishedAtMs = if (timesKnown) savedFinish else System.currentTimeMillis(),
                    versionNumber = savedVersions
                ).withKind(savedKind, dir)
            }
            if (_uiState.value.savedProjectId == projectId) refreshVersionCount(projectId, atLeast = 0)
            turns.lastOrNull { it.done == null }?.let { followInterrupted(projectId, userId, SentChange(it.text, it.sentAtMs)) }
        }
    }

    /** A change that was running when the app was closed: show that it still is, or what became of it. */
    private fun followInterrupted(projectId: String, userId: String, change: SentChange) {
        if (_uiState.value.chatStage != ChatStage.Ready) return
        _uiState.update { it.copy(isTweaking = true, tweakPhase = appContext.appString(R.string.progress_applying_changes), tweakDraft = null) }
        followJob?.cancel()
        followJob = viewModelScope.launch {
            try {
                projectRepository.followChange(projectId, userId, change).collect { news ->
                    when (news) {
                        is ChangeNews.StillRunning -> Unit
                        is ChangeNews.Applied -> showApplied(projectId, news)
                        is ChangeNews.Answered -> {
                            UnsentTweak.forget(appContext, projectId)
                            _uiState.update {
                                it.copy(isTweaking = false, tweakPhase = "", tweakTurns = markLastTweak(it.tweakTurns, true, reply = news.reply), tweakOutcome = TweakOutcome(reply = news.reply))
                            }
                            saveTurns()
                        }
                        is ChangeNews.Failed -> {
                            UnsentTweak.settled(appContext, projectId)
                            _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakTurns = markLastTweak(it.tweakTurns, false), tweakDraft = change.words) }
                            saveTurns()
                        }
                        // nothing is claimed either way; the saved turn stays open, so the next start asks again
                        is ChangeNews.Unconfirmed -> _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakTurns = it.tweakTurns.filter { t -> t.done != null }, tweakDraft = change.words) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("Create", "Could not follow the earlier change: ${e.message}")
                _uiState.update { it.copy(isTweaking = false, tweakPhase = "", tweakTurns = it.tweakTurns.filter { t -> t.done != null }, tweakDraft = change.words) }
            }
        }
    }

    private suspend fun showApplied(projectId: String, news: ChangeNews.Applied) {
        UnsentTweak.forget(appContext, projectId)
        val bundle = try { projectRepository.getProject(projectId)?.bundle?.takeIf { it.isNotBlank() } } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        val dir = bundle?.let {
            try { withContext(Dispatchers.IO) { ZipExtractor.extractBundle(base64Bundle = it, cacheDir = appContext.cacheDir) } } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        }
        _uiState.update {
            it.copy(
                isTweaking = false, tweakPhase = "", tweakDraft = null,
                tweakTurns = markLastTweak(it.tweakTurns, true, notes = news.notes),
                tweakOutcome = news.notes?.let { n -> TweakOutcome(notes = n) },
                bundleDir = dir ?: it.bundleDir,
                bundleBase64 = bundle ?: it.bundleBase64
            )
        }
        com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.CHANGE, lastTweakSentAt())
        if (news.notes?.unchanged != true) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_CHANGE)
        saveTurns()
        refreshVersionCount(projectId, atLeast = _uiState.value.versionNumber)
    }


    /** An answer in words that was on screen when the app was closed. There is no project behind it, so it is kept on the phone. */
    private fun restoreAnswer() {
        val userId = authRepository.currentUser?.uid
        val reply = snapshotPrefs.getString("reply", null)
        if (reply.isNullOrBlank() || userId == null || snapshotPrefs.getString("userId", null) != userId) {
            clearChatSnapshot()
            return
        }
        val prompt = snapshotPrefs.getString("prompt", "") ?: ""
        _uiState.update { it.copy(chatStage = ChatStage.Answered, chatPrompt = prompt, chatReply = reply) }
    }

    /** A question that was waiting when the app was closed: read it again from the server. */
    private fun restoreQuestion() {
        val projectId = snapshotPrefs.getString("projectId", null)
        val userId = authRepository.currentUser?.uid
        if (projectId == null || userId == null || snapshotPrefs.getString("userId", null) != userId) {
            clearChatSnapshot()
            return
        }
        val prompt = snapshotPrefs.getString("prompt", "") ?: ""
        val savedKind = snapshotPrefs.getString(KEY_OUTPUT_KIND, null)
        viewModelScope.launch {
            val progress = try {
                projectRepository.getProgress(projectId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: retrofit2.HttpException) {
                if (e.code() == 404) clearChatSnapshot()
                return@launch
            } catch (e: Exception) {
                return@launch // offline: keep the snapshot for next time
            }
            if (_uiState.value.chatStage != ChatStage.Idle) return@launch
            val question = progress?.question?.takeIf { progress.status.lowercase() == "question" && it.isUsable }
            if (question == null) { clearChatSnapshot(); return@launch } // answered somewhere else, or gone
            _uiState.update { it.copy(chatStage = ChatStage.Question, chatPrompt = prompt, buildProjectId = projectId, buildQuestion = question).withKind(savedKind, null) }
        }
    }

    /**
     * A finished build, change or publish is a success moment (owner rules 2026-12-23 and 2026-12-29: "Enjoying?" after activation or
     * any finished action, shown while the person is looking at the result). It is remembered here; the screen runs it once its
     * result is in front of the person and calm (EnjoyMoment.ready): RatingKit gets the moment first, then the question may show.
     * A later success replaces one not yet shown.
     */
    private fun noteSuccess(placement: String) {
        _uiState.update { it.copy(pendingEnjoy = com.kreativekoala.vibecoder.util.EnjoyMoment.Pending(placement)) }
    }

    private fun checkPendingGeneration() {
        viewModelScope.launch {
            val pendingPrompt = userPreferences.pendingGenerationPrompt.first()
            val pendingTime = userPreferences.pendingGenerationTime.first()?.toLongOrNull()

            if (pendingPrompt != null && pendingTime != null) {
                val elapsedMinutes = (System.currentTimeMillis() - pendingTime) / 60_000
                if (elapsedMinutes < 10) {
                    // Generation was in progress less than 10 min ago — poll for result
                    val userId = authRepository.currentUser?.uid ?: return@launch
                    Log.d("Create", "Found pending generation: \"${pendingPrompt.take(50)}\" (${elapsedMinutes}m ago)")
                    _uiState.update {
                        it.copy(
                            chatStage = ChatStage.Building,
                            chatPrompt = pendingPrompt,
                            buildStartedAtMs = pendingTime,
                            buildPhase = appContext.appString(R.string.progress_checking_app),
                            buildDetail = appContext.appString(R.string.progress_may_still_build),
                            progressPercent = 0.0
                        )
                    }
                    // Knowing the project, follow it: it may have come back as an answer, which leaves no project to find by its words.
                    val knownId = snapshotPrefs.getString("projectId", null)?.takeIf {
                        snapshotPrefs.getString("stage", null) == ChatStage.Building.name &&
                            snapshotPrefs.getString("userId", null) == userId && snapshotPrefs.getString("prompt", null) == pendingPrompt
                    }
                    if (knownId != null) {
                        val kind = OutputKind.fromKey(snapshotPrefs.getString(KEY_OUTPUT_KIND, null)) ?: OutputKind.APP
                        _uiState.update { it.copy(buildProjectId = knownId, chatSlides = kind.isSlides, chatDash = kind.isDash) }
                        startProgressPolling(knownId)
                    } else {
                        pollForCompletedProject(userId)
                    }
                } else {
                    // Too old — clear it
                    userPreferences.clearPendingGeneration()
                }
            }
        }
    }

    /** Called by the screen with the language it is showing; reloads the language-dependent lists when it changed. */
    fun onAppLanguage(lang: String) {
        if (loadedLanguage == null || loadedLanguage == lang) { loadedLanguage = lang; return }
        loadedLanguage = lang
        _uiState.update { it.copy(templates = templateRepository.all(), suggestions = emptyList()) }
        loadSuggestions()
    }

    private fun loadSuggestions() {
        // English: show random 6 from the full pool immediately. Another language: the server returns the ideas translated, so
        // wait for it rather than flash English chips first; the English list below is the offline fallback.
        val lang = AppLanguage.chips()
        loadedLanguage = lang
        val english = lang == "en"
        if (english) _uiState.update { it.copy(suggestions = getRandomSuggestions()) }

        viewModelScope.launch {
            try {
                val suggestions = projectRepository.getSuggestions()
                if (suggestions.isNotEmpty()) {
                    _uiState.update { it.copy(suggestions = suggestions) }
                } else if (!english) {
                    _uiState.update { it.copy(suggestions = getRandomSuggestions()) }
                }
            } catch (e: Exception) {
                Log.e("Create", "Failed to load suggestions: ${e.message}")
                if (!english) _uiState.update { it.copy(suggestions = getRandomSuggestions()) }
            }
        }
    }

    fun suggestNewIdeas() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingSuggestions = true) }
            try {
                val suggestions = projectRepository.suggestNewIdeas()
                if (suggestions.isNotEmpty()) {
                    _uiState.update { it.copy(suggestions = suggestions) }
                } else {
                    _uiState.update { it.copy(suggestions = getRandomSuggestions()) }
                }
            } catch (e: Exception) {
                Log.e("Create", "suggestNewIdeas failed: ${e.message}", e)
                _uiState.update { it.copy(suggestions = getRandomSuggestions()) }
            } finally {
                _uiState.update { it.copy(isLoadingSuggestions = false) }
            }
        }
    }

    fun updatePrompt(prompt: String) {
        _uiState.update {
            val limited = PromptLimit.apply(it.prompt, prompt)
            // The note stays while the box is full, and goes once there is room again.
            val cut = limited.cut || (it.promptCut && limited.text.length >= PromptLimit.MAX_CHARS)
            it.copy(prompt = limited.text, promptCut = cut)
        }
        saveDraftSoon(_uiState.value.prompt)
    }

    /**
     * Quick edit from the preview's panel (only while [CreateUiState.modes] offers it, on a saved project). A saved edit's bundle
     * replaces the one on screen the same way a finished change does; the preview then reloads. Not a change: no version bump.
     */
    suspend fun quickEdit(body: com.kreativekoala.vibecoder.data.model.QuickEditRequest): com.kreativekoala.vibecoder.ui.preview.QuickEditResult {
        val projectId = _uiState.value.savedProjectId ?: return com.kreativekoala.vibecoder.ui.preview.QuickEditResult.Failed(null)
        val r = projectRepository.quickEdit(projectId, body)
        if (r is com.kreativekoala.vibecoder.ui.preview.QuickEditResult.Saved && r.bundle != null) {
            val dir = try {
                withContext(Dispatchers.IO) { ZipExtractor.extractBundle(base64Bundle = r.bundle, cacheDir = appContext.cacheDir) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            if (dir != null) _uiState.update { it.copy(bundleDir = dir, bundleBase64 = r.bundle) }
        }
        return r
    }

    /** Asks the server which modes it offers; a mode it no longer offers is put back to how the screen was before. */
    fun refreshModes() {
        viewModelScope.launch {
            val m = buildModes.refresh()
            _uiState.update {
                it.copy(
                    modes = m, slidesMode = it.slidesMode && m.slides, sourceDoc = if (m.sourceDoc) it.sourceDoc else null,
                    dashMode = it.dashMode && m.dataDash, dataFile = if (m.dataDash) it.dataFile else null
                )
            }
        }
    }

    fun setSlidesMode(on: Boolean) {
        _uiState.update { it.copy(slidesMode = on && it.modes.slides, dashMode = if (on) false else it.dashMode) }
    }

    /** App, Slides or Dashboard: Dashboard only while the server offers it. */
    fun setDashMode(on: Boolean) {
        _uiState.update { it.copy(dashMode = on && it.modes.dataDash, slidesMode = if (on && it.modes.dataDash) false else it.slidesMode) }
    }

    /** A spreadsheet picked with the system picker: checked (type, 5 MB) and read here; a refusal is said in a dialog. */
    fun attachDataFile(uri: android.net.Uri) {
        viewModelScope.launch {
            val r = withContext(Dispatchers.IO) { DataFileReader.read(appContext.contentResolver, uri) }
            when (r) {
                is DataFileReader.Read.Ok -> _uiState.update { if (it.modes.dataDash) it.copy(dataFile = r.file) else it }
                is DataFileReader.Read.Refused -> _uiState.update {
                    it.copy(errorMessage = appContext.appString(com.kreativekoala.vibecoder.data.repository.DashRules.message(r.problem)), urlBlocked = false)
                }
            }
        }
    }

    @androidx.annotation.VisibleForTesting
    internal fun setDataFileForTest(file: com.kreativekoala.vibecoder.data.model.DataFile) {
        _uiState.update { it.copy(dataFile = file) }
    }

    fun removeDataFile() {
        _uiState.update { it.copy(dataFile = null) }
    }

    /** "Replace data" on the dashboard this thread built: the preview on screen shows the new bundle (as after a quick edit). */
    fun dashDataReplaced(bundle: String) {
        viewModelScope.launch {
            val dir = try {
                withContext(Dispatchers.IO) { ZipExtractor.extractBundle(base64Bundle = bundle, cacheDir = appContext.cacheDir) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            if (dir != null) _uiState.update { it.copy(bundleDir = dir, bundleBase64 = bundle) }
        }
    }

    /** A document picked with the system picker: checked (type, 10 MB) and read here; a refusal is said in a dialog. */
    fun attachDocument(uri: android.net.Uri) {
        viewModelScope.launch {
            val r = withContext(Dispatchers.IO) { SourceDocReader.read(appContext.contentResolver, uri) }
            when (r) {
                is SourceDocReader.Read.Ok -> _uiState.update { if (it.modes.sourceDoc) it.copy(sourceDoc = r.doc) else it }
                is SourceDocReader.Read.Refused -> _uiState.update {
                    it.copy(errorMessage = appContext.appString(com.kreativekoala.vibecoder.data.repository.SourceDocRules.message(r.problem)), urlBlocked = false)
                }
            }
        }
    }

    fun removeDocument() {
        _uiState.update { it.copy(sourceDoc = null) }
    }

    fun setReferenceImage(base64: String?) {
        _uiState.update { it.copy(referenceImageBase64 = base64) }
    }

    /** The picked reference image could not be read (cloud-only file, revoked permission, too large). */
    fun setImageError() {
        _uiState.update { it.copy(errorMessage = appContext.appString(R.string.create_image_attach_failed), urlBlocked = false) }
    }

    /**
     * Validates prompt for code injection, malicious content, and non-app requests.
     * Returns an error message if invalid, null if OK.
     */
    private fun validatePrompt(prompt: String): String? {
        val lower = prompt.lowercase()

        // Block code injection attempts (Python, JS, shell imports/commands)
        val codePatterns = listOf(
            "import os", "import subprocess", "import asyncio", "import sys",
            "require(", "eval(", "exec(", "system(",
            "subprocess.", "os.system", "os.popen",
            "child_process", "puppeteer", "selenium",
            "websocket.server", "websockets.connect",
            "#!/", "bash -c", "curl ", "wget ",
            "rm -rf", "chmod ", "chown ",
            "def __", "if __name__",
            "<script>", "javascript:", "onerror=",
            "document.cookie", "window.location"
        )
        if (codePatterns.any { lower.contains(it) }) {
            return appContext.appString(R.string.err_prompt_looks_like_code)
        }

        // Block prompts that are mostly code (high special character ratio)
        val codeChars = prompt.count { it in "{}();=<>[]" }
        if (codeChars > prompt.length * 0.1 && prompt.length > 50) {
            return appContext.appString(R.string.err_prompt_no_code)
        }

        // Block URLs; on the Create screen the person can have them taken out (stripUrlsAndStart)
        if (PromptLinks.contains(prompt)) {
            return appContext.appString(R.string.err_prompt_no_urls)
        }

        return null
    }

    fun startGeneration() {
        val currentState = _uiState.value
        val prompt = currentState.prompt.trim()
        if (prompt.isEmpty()) return

        // The box cannot hold more than the server takes; text that got in another way is not sent to be refused.
        if (prompt.length > PromptLimit.MAX_CHARS) {
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.create_prompt_limit, PromptLimit.MAX_CHARS)) }
            return
        }

        // Validate prompt for malicious content
        val validationError = validatePrompt(prompt)
        if (validationError != null) {
            // Links are checked last, so this error means links were the only problem.
            val onlyLinks = validationError == appContext.appString(R.string.err_prompt_no_urls)
            _uiState.update { it.copy(errorMessage = validationError, urlBlocked = onlyLinks) }
            return
        }

        // a dashboard is built from a spreadsheet: without one, say so instead of doing nothing
        if (currentState.dashMode && currentState.modes.dataDash && currentState.dataFile == null) {
            _uiState.update { it.copy(errorMessage = appContext.appString(com.kreativekoala.vibecoder.data.repository.DashRules.message(com.kreativekoala.vibecoder.data.repository.DashRules.Problem.MISSING)), urlBlocked = false) }
            return
        }

        // Hard paywall gate — check at the *action*, not just app launch. Previously
        // the limit was only checked when AppContentWithPaywallGate first mounted,
        // so a user could keep building indefinitely once their session started.
        if (GenerationLimit.isOverLimit(MainActivity.isPremiumUser(appContext), MainActivity.getGenerationCount(appContext))) {
            FirebaseAnalyticsHelper.logDailyLimitReached()
            _uiState.update { it.copy(showHardPaywall = true) }
            return
        }

        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_generate)) }
            return
        }
        val userName = authRepository.currentUser?.displayName ?: "VibeBuild User"

        val image = currentState.referenceImageBase64
        val dash = currentState.dashMode && currentState.modes.dataDash
        val slides = !dash && currentState.slidesMode && currentState.modes.slides
        val doc = currentState.sourceDoc?.takeIf { currentState.modes.sourceDoc && !dash }
        val dataFile = currentState.dataFile?.takeIf { dash }
        val stage = currentState.chatStage
        if (stage == ChatStage.Planning || stage == ChatStage.PlanReady || stage == ChatStage.Building) return

        finishing = false
        if (stage == ChatStage.Answered) clearChatSnapshot()
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Planning,
                chatPrompt = prompt,
                chatImageBase64 = image,
                chatSlides = slides,
                chatSourceDoc = doc,
                chatDash = dash,
                chatDataFile = dataFile,
                dataFile = if (dash) null else it.dataFile,
                prompt = "",
                referenceImageBase64 = null,
                sourceDoc = null,
                buildPlan = null,
                buildProjectId = null,
                buildStartedAtMs = System.currentTimeMillis(),
                buildFinishedAtMs = null,
                buildEvents = emptyList(),
                buildFailure = null,
                buildQuestion = null,
                isAnswering = false,
                answerError = null,
                chatReply = null,
                buildNotes = null,
                buildSelfTest = null,
                buildNextSteps = emptyList(),
                openQuestions = emptyList(),
                openAnswerFailed = false,
                tweakOutcome = null,
                buildPhase = "",
                buildDetail = "",
                progressPercent = 0.0,
                showPreview = false,
                bundleDir = null,
                bundleBase64 = null,
                savedProjectId = null, tweakDraft = null,
                previewUrl = null,
                tweakTurns = emptyList(),
                versionNumber = 0,
                feedbackSent = null,
                deployedUrl = null
            )
        }
        forgetDraft() // the description is now the build's (chatPrompt); the next session opens with an empty box

        // A short prompt without an image skips the plan step: one tap, straight to the build. A deck always shows its outline first.
        // A dashboard never gets an app outline: its charts come from the data.
        if (dash || (!slides && !PlanPolicy.shouldAskForPlan(prompt, image != null))) {
            beginBuild()
            return
        }

        // Optional plan step: if the endpoint is missing/slow/fails, go straight to building.
        planJob = viewModelScope.launch {
            // One retry after the server's short Retry-After (PlanRetry); each try has its own 10 s window.
            val plan = com.kreativekoala.vibecoder.data.repository.PlanRetry.run(
                attempt = {
                    withTimeoutOrNull(com.kreativekoala.vibecoder.data.repository.PlanRetry.ATTEMPT_TIMEOUT_MS) {
                        projectRepository.planAttempt(prompt, if (slides) com.kreativekoala.vibecoder.data.repository.SlidesText.OUTPUT_SLIDES else null)
                    }
                        ?: com.kreativekoala.vibecoder.data.repository.PlanAttempt.Failed
                },
                wait = { kotlinx.coroutines.delay(it) }
            )
            if (_uiState.value.chatStage != ChatStage.Planning) return@launch
            if (plan != null) {
                _uiState.update { it.copy(chatStage = ChatStage.PlanReady, buildPlan = plan) }
            } else {
                beginBuild()
            }
        }
    }

    /** The outline the person changed before Build (null = build from the shown outline or the words alone). */
    private var editedPlan: com.kreativekoala.vibecoder.data.model.BuildPlan? = null

    fun confirmPlan() {
        if (_uiState.value.chatStage != ChatStage.PlanReady) return
        editedPlan = null
        beginBuild()
    }

    /** Build from the outline as the person changed it. An unchanged outline is the same as [confirmPlan]. */
    fun confirmEditedPlan(plan: com.kreativekoala.vibecoder.data.model.BuildPlan) {
        val s = _uiState.value
        if (s.chatStage != ChatStage.PlanReady) return
        val clean = PlanPolicy.cleanEdited(plan) ?: return
        editedPlan = if (PlanPolicy.samePlan(clean, s.buildPlan)) null else clean
        _uiState.update { it.copy(buildPlan = clean) }
        beginBuild()
    }

    /** The "just build" path while the plan is still being written: skip it. */
    fun skipPlan() {
        if (_uiState.value.chatStage != ChatStage.Planning) return
        planJob?.cancel()
        editedPlan = null
        beginBuild()
    }

    /** Back to the idle composer with the original prompt restored for editing. */
    fun editPrompt() {
        cancelJobs()
        if (_uiState.value.chatStage == ChatStage.Question || _uiState.value.chatStage == ChatStage.Answered) clearChatSnapshot()
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Idle,
                prompt = it.chatPrompt,
                referenceImageBase64 = it.chatImageBase64,
                slidesMode = it.chatSlides && it.modes.slides,
                sourceDoc = it.chatSourceDoc?.takeIf { _ -> it.modes.sourceDoc },
                dashMode = it.chatDash && it.modes.dataDash,
                dataFile = it.chatDataFile?.takeIf { _ -> it.modes.dataDash },
                buildPlan = null,
                buildFailure = null,
                buildQuestion = null,
                isAnswering = false,
                answerError = null,
                chatReply = null
            )
        }
    }

    private fun beginBuild() {
        val s = _uiState.value
        val prompt = s.chatPrompt
        val image = s.chatImageBase64
        val dashFile = s.chatDataFile?.takeIf { s.chatDash }
        val outputType = when {
            dashFile != null -> com.kreativekoala.vibecoder.data.repository.DashRules.OUTPUT_DASHBOARD
            s.chatSlides -> com.kreativekoala.vibecoder.data.repository.SlidesText.OUTPUT_SLIDES
            else -> null
        }
        val sourceDoc = s.chatSourceDoc.takeIf { dashFile == null }
        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(chatStage = ChatStage.Idle, prompt = prompt, errorMessage = appContext.appString(R.string.err_sign_in_generate)) }
            return
        }
        val userName = authRepository.currentUser?.displayName ?: "VibeBuild User"

        finishing = false
        _uiState.update { it.copy(pendingEnjoy = null) }
        saveChatSnapshot(ChatStage.Building, null)
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Building,
                buildStartedAtMs = System.currentTimeMillis(),
                buildPhase = "Generate",
                buildStage = BuildStages.WORKING, buildRepaired = false,
                buildDetail = appContext.appString(R.string.progress_starting_build),
                progressPercent = 0.0
            )
        }

        generationJob = viewModelScope.launch {
            // Persist generation state so we can recover if app is killed
            userPreferences.savePendingGeneration(prompt)
            // Funnel marker: the first build started on this install (the count is read before it is incremented).
            if (MainActivity.getGenerationCount(appContext) == 0) {
                FirebaseAnalyticsHelper.logFirstBuildStarted(hasReferenceImage = image != null)
            }
            com.kreativekoala.vibecoder.analytics.ActivationSteps.step(com.kreativekoala.vibecoder.analytics.ActivationSteps.BUILD_STARTED) // once per install
            // Track generation count for paywall
            MainActivity.incrementGenerationCount(appContext)

            var queuedProjectId: String? = null
            try {
                projectRepository.generate(
                    prompt = prompt,
                    userId = userId,
                    userName = userName,
                    referenceImage = image,
                    editedPlan = editedPlan,
                    outputType = outputType,
                    sourceDoc = sourceDoc,
                    dataFile = dashFile
                ).collect { event ->
                    when (event) {
                        is SseEvent.Queued -> {
                            queuedProjectId = event.projectId
                            _uiState.update { it.copy(buildProjectId = event.projectId, buildStage = if (it.buildStage == BuildStages.WORKING) "queued" else it.buildStage) }
                            saveChatSnapshot(ChatStage.Building, event.projectId) // so a restart can follow this very build
                            Log.d("Create", "Build queued: projectId=${event.projectId}")
                            startProgressPolling(event.projectId)
                        }
                        is SseEvent.Status -> applySseStatus(event)
                        is SseEvent.Result -> {
                            val pid = event.projectId ?: queuedProjectId
                            if (pid != null) {
                                finishReady(pid, event.bundle, event.previewUrl, event.notes, NextStepsParser.parse(event.nextSteps), OpenQuestionsParser.parse(event.openQuestions), SelfTestParser.parse(event.selfTest))
                            }
                        }
                        is SseEvent.Reply -> showAnswer(event.reply)
                        is SseEvent.Error -> {
                            Log.w("Create", "SSE error during generation: ${event.error}")
                            if (event.systemBusy) {
                                showSystemBusy()
                            } else if (queuedProjectId == null) {
                                failBuild(if (event.httpStatus == 401) appContext.appString(R.string.err_sign_in_changes) else if (event.rawHttp) appContext.appString(R.string.build_failed_try_again) else event.error)
                            }
                            // else: build may still be running; the progress poller decides
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("Create", "SSE stream dropped: ${e.message}")
            }
            // Stream closed. Without a projectId we can never learn the outcome.
            if (queuedProjectId == null && _uiState.value.chatStage == ChatStage.Building) {
                failBuild(appContext.appString(R.string.err_build_start), category = "start_failed")
            }
        }
    }

    @Volatile private var finishing = false

    private fun cancelJobs() {
        followJob?.cancel()
        planJob?.cancel()
        generationJob?.cancel()
        progressJob?.cancel()
    }

    private fun applySseStatus(event: SseEvent.Status) {
        _uiState.update {
            val msg = ServerProgressText.lineOrLocalized(appContext, event.phase, event.message.ifEmpty { event.detail }, event.stageText)
            val events = if (msg.isNotEmpty() && it.buildEvents.lastOrNull()?.message != msg)
                it.buildEvents + ProgressEvent(phase = event.phase, message = msg) else it.buildEvents
            val stage = event.stage?.let { s -> BuildStages.read(s) }
            it.copy(
                buildPhase = event.phase.ifEmpty { it.buildPhase },
                buildStage = stage ?: it.buildStage,
                buildRepaired = it.buildRepaired || stage == "repairing",
                buildDetail = ServerProgressText.lineOrLocalized(appContext, event.phase, event.detail.ifEmpty { event.message }, event.stageText),
                progressPercent = maxOf(it.progressPercent, event.resolvedProgress()),
                buildEvents = events
            )
        }
    }

    /**
     * Polls GET api/projects/{id}/progress every ~2s. If the endpoint 404s twice, degrades to
     * checking project status every ~10s (the old behavior).
     */
    private fun startProgressPolling(projectId: String) {
        if (progressJob?.isActive == true) return
        progressJob = viewModelScope.launch {
            val started = System.currentTimeMillis()
            var unsupported = 0
            var tick = 0
            while (_uiState.value.chatStage == ChatStage.Building) {
                if (System.currentTimeMillis() - started > 12 * 60_000L) {
                    failBuild(appContext.appString(R.string.err_build_maybe_running), Moment.BUILD_SLOW, category = "timeout")
                    return@launch
                }
                delay(2_000)
                tick++
                if (_uiState.value.chatStage != ChatStage.Building) return@launch
                try {
                    val p = if (unsupported < 2) {
                        projectRepository.getProgress(projectId).also { if (it == null) unsupported++ }
                    } else null
                    if (p != null) {
                        _uiState.update {
                            it.copy(
                                buildPhase = p.phase.ifEmpty { it.buildPhase },
                                buildStage = if (p.status.lowercase() == "building") BuildStages.read(p.stage) else it.buildStage,
                                buildRepaired = it.buildRepaired || p.repaired,
                                buildDetail = ServerProgressText.lineOrLocalized(appContext, p.phase, p.detail, p.stageText).ifEmpty { it.buildDetail },
                                progressPercent = maxOf(it.progressPercent, p.percent),
                                buildEvents = p.events?.takeIf { e -> e.isNotEmpty() }?.let { e -> ServerProgressText.localizeEvents(appContext, e) } ?: it.buildEvents
                            )
                        }
                        when (p.status.lowercase()) {
                            "ready" -> { finishReady(projectId, null, null, p.notes, NextStepsParser.parse(p.nextSteps), OpenQuestionsParser.parse(p.openQuestions), SelfTestParser.parse(p.selfTest)); return@launch }
                            "failed" -> {
                                if (p.systemBusy) showSystemBusy() else failBuild(
                                    p.error?.let { e -> (com.kreativekoala.vibecoder.data.repository.SlidesText.resFor(e) ?: com.kreativekoala.vibecoder.data.repository.DashRules.resForServerLine(e))?.let { appContext.appString(it) } ?: e }
                                        ?: appContext.appString(if (_uiState.value.chatSlides) R.string.slides_err_build else if (_uiState.value.chatDash) R.string.dash_err_build else R.string.err_build_failed)
                                )
                                return@launch
                            }
                            "question" -> { showQuestion(projectId, p.question); return@launch }
                            "reply" -> { showAnswer(p.reply); return@launch }
                        }
                    } else if (tick % 5 == 0) {
                        val project = projectRepository.getProject(projectId)
                        when (project?.status?.lowercase()) {
                            "ready" -> { finishReady(projectId, null, null); return@launch }
                            "failed" -> { failBuild(appContext.appString(R.string.err_build_failed)); return@launch }
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.d("Create", "Progress poll failed: ${e.message}")
                }
            }
        }
    }

    /** Recovery path: no projectId known, so find the project by prompt, then track it. */
    private fun pollForCompletedProject(userId: String) {
        progressJob = viewModelScope.launch {
            val prompt = _uiState.value.chatPrompt
            for (attempt in 1..30) {
                delay(10_000)
                if (_uiState.value.chatStage != ChatStage.Building) return@launch
                _uiState.update { it.copy(buildDetail = "Checking for your project... (${attempt * 10}s)") }
                try {
                    val projects = projectRepository.getMyProjects(userId)
                    val match = projects.firstOrNull { p ->
                        p.description == prompt || p.title.lowercase().startsWith(
                            prompt.trim().split("\\s+".toRegex()).take(4).joinToString(" ").lowercase().take(30)
                        )
                    }
                    if (match != null) {
                        _uiState.update { it.copy(buildProjectId = match.id) }
                        if (match.status?.lowercase() == "ready") {
                            finishReady(match.id, null, null)
                        } else {
                            progressJob = null
                            startProgressPolling(match.id)
                        }
                        return@launch
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.d("Create", "Poll attempt $attempt failed: ${e.message}")
                }
            }
            failBuild(appContext.appString(R.string.err_build_maybe_running), Moment.BUILD_SLOW, category = "timeout")
        }
    }

    /** When the change in progress was sent (its turn's sentAtMs), for SessionTrail's wait; 0 when unknown. */
    private fun lastTweakSentAt(): Long = _uiState.value.tweakTurns.lastOrNull()?.sentAtMs ?: 0L

    /** A fixed code for a failed change stream, never its message. */
    private fun changeErrorCode(event: SseEvent.Error): String = when {
        event.systemBusy -> "system_busy"
        event.connectionLost -> "connection_lost"
        else -> "change_error"
    }

    /**
     * [moment]: which failure this is for the install record and the optional question (a build that ran out of patience is [Moment.BUILD_SLOW]).
     * [category] is a short fixed label for analytics; the message itself is never logged.
     */
    private fun failBuild(message: String, moment: String = Moment.BUILD_FAILED, category: String = "build_failed") {
        clearChatSnapshot()
        viewModelScope.launch { userPreferences.clearPendingGeneration() }
        var failed = false
        _uiState.update {
            failed = it.chatStage != ChatStage.Ready
            if (!failed) it
            else {
                com.kreativekoala.vibecoder.util.RatingQuiet.error(category) // stay quiet for a while after a failed build
                FirebaseAnalyticsHelper.logGenerationFailed(category)
                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.BUILD, it.buildStartedAtMs, category)
                it.copy(chatStage = ChatStage.Failed, buildFailure = message, buildFinishedAtMs = System.currentTimeMillis())
            }
        }
        if (failed) RiskPrompts.onMoment(appContext, moment) // no-op unless the lifecycle feature is on and agreed to
    }

    /** The build server could not take the build: back to the composer with the words kept, and the busy dialog. */
    private suspend fun showSystemBusy() {
        userPreferences.clearPendingGeneration()
        cancelJobs()
        clearChatSnapshot()
        _uiState.update {
            it.copy(chatStage = ChatStage.Idle, prompt = it.chatPrompt, referenceImageBase64 = it.chatImageBase64,
                slidesMode = it.chatSlides && it.modes.slides, sourceDoc = it.chatSourceDoc?.takeIf { _ -> it.modes.sourceDoc },
                dashMode = it.chatDash && it.modes.dataDash, dataFile = it.chatDataFile?.takeIf { _ -> it.modes.dataDash }, showSystemBusyDialog = true)
        }
    }

    /** The build came back with a question: show it and wait for the person. */
    private suspend fun showQuestion(projectId: String, question: BuildQuestion?) {
        if (question == null || !question.isUsable) { failBuild(appContext.appString(R.string.err_build_failed)); return }
        userPreferences.clearPendingGeneration()
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Question, buildProjectId = projectId, buildQuestion = question,
                isAnswering = false, answerError = null, buildFinishedAtMs = System.currentTimeMillis()
            )
        }
        saveChatSnapshot(ChatStage.Question, projectId)
    }

    /** The message was a greeting or a question: show the answer. Nothing was built and the server keeps no project for it. */
    private suspend fun showAnswer(reply: String?) {
        val words = reply?.trim().orEmpty()
        if (words.isEmpty()) { failBuild(appContext.appString(R.string.err_build_failed)); return }
        userPreferences.clearPendingGeneration()
        MainActivity.refundGenerationCount(appContext)
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Answered, chatReply = words, buildPlan = null, buildProjectId = null, savedProjectId = null,
                buildFinishedAtMs = System.currentTimeMillis()
            )
        }
        saveChatSnapshot(ChatStage.Answered, null)
    }

    fun answerOption(index: Int) {
        if (_uiState.value.buildQuestion?.choices()?.getOrNull(index) != null) answer(option = index, text = null)
    }

    /** "Something else": the person's own words. */
    fun answerText(text: String) {
        val words = text.trim()
        if (words.isEmpty()) return
        val invalid = validatePrompt(words)
        if (invalid != null) { _uiState.update { it.copy(answerError = invalid) }; return }
        answer(option = null, text = words)
    }

    private fun answer(option: Int?, text: String?) {
        val s = _uiState.value
        val question = s.buildQuestion ?: return
        val projectId = s.buildProjectId ?: return
        if (s.chatStage != ChatStage.Question || s.isAnswering) return
        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(answerError = appContext.appString(R.string.err_sign_in_generate)) }
            return
        }
        _uiState.update { it.copy(isAnswering = true, answerError = null) }
        generationJob = viewModelScope.launch {
            try {
                projectRepository.answer(projectId, AnswerRequest(userId, option, text, question.round, s.chatImageBase64))
            } catch (e: CancellationException) {
                throw e
            } catch (e: retrofit2.HttpException) {
                // 409: already answered (a double tap, another device). Following the build shows whatever is true now.
                if (e.code() != 409) { answerRefused(e.response()?.errorBody()?.string()); return@launch }
            } catch (e: Exception) {
                answerRefused(null)
                return@launch
            }
            finishing = false
            _uiState.update {
                it.copy(
                    chatStage = ChatStage.Building, buildQuestion = null, isAnswering = false,
                    buildStartedAtMs = System.currentTimeMillis(), buildFinishedAtMs = null, buildEvents = emptyList(),
                    buildPhase = "Generate", buildStage = BuildStages.WORKING, buildRepaired = false, buildDetail = appContext.appString(R.string.progress_starting_build), progressPercent = 0.0
                )
            }
            saveChatSnapshot(ChatStage.Building, projectId)
            userPreferences.savePendingGeneration(s.chatPrompt)
            progressJob?.cancel()
            progressJob = null
            startProgressPolling(projectId)
        }
    }

    private fun answerRefused(body: String?) {
        val message = body?.let { SseHttpErrors.serverMessage(it) } ?: appContext.appString(R.string.err_build_start)
        _uiState.update { it.copy(isAnswering = false, answerError = message) }
    }

    private suspend fun finishReady(projectId: String, inlineBundle: String?, inlinePreview: String?, notes: BuildNotes? = null, nextSteps: List<NextStepItem> = emptyList(), openQuestions: List<OpenQuestion> = emptyList(), selfTest: SelfTestList? = null) {
        if (finishing) return
        finishing = true
        var bundle = inlineBundle?.takeIf { it.isNotBlank() }
        var previewUrl = inlinePreview
        if (bundle == null) {
            try {
                val p = projectRepository.getProject(projectId)
                bundle = p?.bundle?.takeIf { it.isNotBlank() }
                previewUrl = previewUrl ?: p?.previewUrl
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("Create", "Fetching finished project failed: ${e.message}")
            }
        }
        val dir = bundle?.let {
            try {
                withContext(Dispatchers.IO) { ZipExtractor.extractBundle(base64Bundle = it, cacheDir = appContext.cacheDir) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("Create", "Bundle extract failed: ${e.message}")
                null
            }
        }
        userPreferences.clearPendingGeneration()
        com.kreativekoala.vibecoder.analytics.ActivationSteps.step(com.kreativekoala.vibecoder.analytics.ActivationSteps.CORE_DONE) // once per install
        run {
            val name = com.kreativekoala.vibecoder.util.ReadyNotice.appName(null, _uiState.value.chatPrompt.ifBlank { _uiState.value.prompt })
            NotificationHelper.showGenerationComplete(
                appContext,
                title = com.kreativekoala.vibecoder.util.ReadyNotice.title(appContext),
                body = com.kreativekoala.vibecoder.util.ReadyNotice.body(appContext, name),
                projectId = projectId
            )
        }
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Ready,
                buildProjectId = projectId,
                savedProjectId = projectId,   // server auto-saves builds
                bundleDir = dir,
                bundleBase64 = bundle,
                previewUrl = previewUrl,
                buildNotes = notes?.takeIf { n -> n.hasContent },
                buildSelfTest = selfTest,
                buildNextSteps = nextSteps,
                openQuestions = openQuestions,
                openAnswerFailed = false,
                progressPercent = 100.0,
                buildPhase = "Complete",
                buildFinishedAtMs = System.currentTimeMillis()
            ).withKind(OutputKind.of(it.chatSlides, it.chatDash).key, dir)
        }
        saveChatSnapshot(ChatStage.Ready, projectId)
        refreshVersionCount(projectId)
        FirebaseAnalyticsHelper.logGenerationCompleted()
        com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.BUILD, _uiState.value.buildStartedAtMs)
        // Activation: shown once the person opens this build's preview, never over the completion card (only if there is something to preview).
        if (dir != null || previewUrl != null) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_BUILD)
        // A person's first app (they have one): remember it so the app can remind them the next day to change it once (NextStepPrefs).
        try {
            val uid = authRepository.currentUser?.uid
            if (uid != null && projectRepository.countMyProjects(uid) <= 1) NextStepPrefs.recordFirstBuild(appContext, projectId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // best effort: no reminder is better than a failed build screen
        }
    }

    /** Leave the finished/failed thread and return to a blank composer. */
    fun newChat() {
        cancelJobs()
        finishing = false
        clearChatSnapshot()
        forgetDraft()
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Idle, chatPrompt = "", chatImageBase64 = null, chatSlides = false, chatSourceDoc = null, chatDash = false, chatDataFile = null, buildPlan = null,
                buildProjectId = null, buildEvents = emptyList(), buildFailure = null, buildPhase = "",
                buildDetail = "", progressPercent = 0.0, previewUrl = null, tweakTurns = emptyList(),
                showPreview = false, bundleDir = null, bundleBase64 = null, savedProjectId = null, tweakDraft = null,
                deployedUrl = null, showDeployDialog = false, isTweaking = false, tweakPhase = "",
                feedbackSent = null, versionNumber = 0, buildFinishedAtMs = null,
                buildQuestion = null, isAnswering = false, answerError = null,
                chatReply = null, buildNotes = null, buildSelfTest = null, buildNextSteps = emptyList(), tweakOutcome = null,
                openQuestions = emptyList(), openAnswerFailed = false, pendingEnjoy = null
            )
        }
    }

    fun openPreview() {
        _uiState.update { it.copy(showPreview = true, tweakOutcome = null) }
        refreshVersionCountOnPreview()
    }

    /**
     * The preview's chip reads the history again each time the preview opens: the count read when the first build finished is 0 (the
     * code repo is made just after), and the chip stayed hidden while the history listed v1.
     */
    private fun refreshVersionCountOnPreview() {
        val projectId = _uiState.value.savedProjectId ?: return
        if (_uiState.value.isTweaking) return // a change in progress reads the count when it lands
        refreshVersionCount(projectId)
    }

    /** Close the preview overlay but keep the chat thread intact. */
    fun closePreview() {
        _uiState.update { it.copy(showPreview = false, showDeployDialog = false, tweakOutcome = null) }
    }

    fun openPublish() {
        _uiState.update { it.copy(showPreview = true, showDeployDialog = true, tweakOutcome = null) }
        refreshVersionCountOnPreview()
    }

    /** Called after a successful purchase from the hard paywall — re-checks the
     * `is_premium` flag set by MainActivity and lets the user resume. */
    fun onPaywallPurchaseSuccess() {
        _uiState.update { it.copy(showHardPaywall = false) }
    }

    /** The screen ran the success path for [CreateUiState.pendingEnjoy]. */
    fun enjoyMomentHandled() {
        _uiState.update { it.copy(pendingEnjoy = null) }
    }

    fun cancelGeneration() {
        cancelJobs()
        clearChatSnapshot()
        viewModelScope.launch { userPreferences.clearPendingGeneration() }
        _uiState.update {
            it.copy(
                chatStage = ChatStage.Idle,
                prompt = it.chatPrompt,
                referenceImageBase64 = it.chatImageBase64,
                slidesMode = it.chatSlides && it.modes.slides,
                sourceDoc = it.chatSourceDoc?.takeIf { _ -> it.modes.sourceDoc },
                dashMode = it.chatDash && it.modes.dataDash,
                dataFile = it.chatDataFile?.takeIf { _ -> it.modes.dataDash },
                isGenerating = false,
                progressPercent = 0.0,
                buildPhase = "",
                buildDetail = "",
                buildEvents = emptyList(),
                buildPlan = null
            )
        }
    }

    fun saveProject() {
        val currentState = _uiState.value
        if (currentState.savedProjectId != null) return // already saved (server auto-saves builds)
        // nothing to save from here, or no session: say so instead of a Save button that does nothing
        val bundleBase64 = currentState.bundleBase64 ?: run { _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_save_project)) }; return }
        val userId = authRepository.currentUser?.uid ?: run { _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_changes)) }; return }
        val userName = authRepository.currentUser?.displayName ?: "VibeBuild User"

        // Auto-derive title from first 6 words of prompt (matching iOS)
        val title = currentState.prompt.trim()
            .split("\\s+".toRegex())
            .take(6)
            .joinToString(" ")
            .take(80)
            .ifBlank { appContext.getString(R.string.create_default_project_title) }

        viewModelScope.launch {
            _uiState.update { it.copy(isSaving = true) }

            try {
                val projectId = projectRepository.saveProject(
                    title = title,
                    description = currentState.prompt,
                    bundle = bundleBase64,
                    creatorId = userId,
                    creatorName = userName,
                    initialPrompt = currentState.prompt
                )

                _uiState.update {
                    it.copy(
                        isSaving = false,
                        savedProjectId = projectId
                    )
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isSaving = false,
                        errorMessage = appContext.getString(R.string.create_error_save_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))
                    )
                }
            }
        }
    }

    fun dismissPreview() {
        _uiState.update {
            it.copy(
                showPreview = false,
                bundleDir = null,
                bundleBase64 = null,
                prompt = "",
                referenceImageBase64 = null,
                savedProjectId = null, tweakDraft = null,
                deployedUrl = null,
                showDeployDialog = false,
                isDeploying = false,
                isTweaking = false,
                tweakPhase = "",
                tweakOutcome = null,
                feedbackSent = null,
                errorMessage = null
            )
        }
    }


    fun updateSimulatedProgress(progress: Double) {
        _uiState.update { it.copy(simulatedProgress = progress) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null, urlBlocked = false) }
    }

    /** "Remove links and build": takes the links out of the description and builds what is left. */
    fun stripUrlsAndStart() {
        val stripped = PromptLinks.strip(_uiState.value.prompt)
        if (stripped.isEmpty()) {
            // Nothing but links: keep them in the box and ask for a description instead.
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_prompt_no_urls), urlBlocked = false) }
            return
        }
        _uiState.update { it.copy(prompt = stripped, errorMessage = null, urlBlocked = false) }
        startGeneration()
    }

    fun dismissSystemBusyDialog() {
        _uiState.update { it.copy(showSystemBusyDialog = false) }
    }

    /** [runtimeErrors]: what the app threw in the preview, when the change is a "Fix this". */
    /** [openAnswer]: the change is an answer to an open question ([answerOpenQuestion]); it is not put back in the change box. */
    fun tweakProject(tweakDescription: String, via: String? = null, runtimeErrors: List<String> = emptyList(), openAnswer: OpenAnswer? = null) {
        val desc = tweakDescription.trim()
        if (desc.isEmpty()) return
        val draft = desc.takeIf { openAnswer == null }

        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_sign_in_tweak), tweakDraft = draft) }
            return
        }
        val userName = authRepository.currentUser?.displayName ?: "VibeBuild User"

        if (_uiState.value.isTweaking) return
        _uiState.update { it.copy(tweakDraft = if (openAnswer == null) null else it.tweakDraft, openAnswerFailed = false) }
        if (openAnswer != null) _uiState.update { it.copy(openQuestions = OpenQuestionsParser.withStatus(it.openQuestions, openAnswer.questionId, OpenQuestion.STATUS_CHANGING)) }
        // an answer that did not get in is open again (the server re-opens it too)
        val reopen: (CreateUiState) -> CreateUiState = { st ->
            if (openAnswer == null) st else st.copy(openQuestions = OpenQuestionsParser.withStatus(st.openQuestions, openAnswer.questionId, OpenQuestion.STATUS_OPEN), openAnswerFailed = true)
        }
        NextStepPrefs.markTweaked(appContext) // the next-day reminder is only for people who have not changed their first app
        // someone fixing a broken app is not asked to rate this one
        if (runtimeErrors.isNotEmpty()) {
            com.kreativekoala.vibecoder.util.RatingQuiet.error("runtime_errors")
            _uiState.update { it.copy(pendingEnjoy = null) }
        }
        followJob?.cancel()
        if (_uiState.value.chatStage == ChatStage.Ready) {
            _uiState.update { it.copy(tweakTurns = it.tweakTurns.filter { t -> t.done != null } + TweakTurn(desc, sentAtMs = System.currentTimeMillis())) }
        }

        viewModelScope.launch {
            // Auto-save if not already saved
            var projectId = _uiState.value.savedProjectId
            if (projectId == null) {
                val currentState = _uiState.value
                val bundleBase64 = currentState.bundleBase64 ?: run {
                    _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_no_project_tweak), tweakDraft = draft) }
                    return@launch
                }
                val title = currentState.prompt.trim()
                    .split("\\s+".toRegex())
                    .take(6)
                    .joinToString(" ")
                    .take(80)
                    .ifBlank { appContext.getString(R.string.create_default_project_title) }

                try {
                    projectId = projectRepository.saveProject(
                        title = title,
                        description = currentState.prompt,
                        bundle = bundleBase64,
                        creatorId = userId,
                        creatorName = userName,
                        initialPrompt = currentState.prompt
                    )
                    _uiState.update { it.copy(savedProjectId = projectId) }
                } catch (e: Exception) {
                    _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_save_before_tweak, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e)), tweakDraft = draft) }
                    return@launch
                }
            }

            if (projectId == null) {
                _uiState.update { it.copy(errorMessage = appContext.appString(R.string.err_save_project), tweakDraft = draft) }
                return@launch
            }

            _uiState.update { it.copy(isTweaking = true, tweakPhase = appContext.appString(R.string.progress_applying_changes), tweakOutcome = null) }
            UnsentTweak.keep(appContext, projectId, desc)
            saveTurns()

            try {
                projectRepository.tweak(
                    projectId = projectId,
                    userId = userId,
                    tweakDescription = desc,
                    via = via,
                    runtimeErrors = runtimeErrors,
                    openAnswer = openAnswer
                ).collect { event ->
                    when (event) {
                        is SseEvent.Queued -> { /* not used for tweaks */ }
                        is SseEvent.Status -> {
                            _uiState.update {
                                it.copy(tweakPhase = ServerProgressText.lineOrLocalized(appContext, event.phase, event.detail.ifEmpty { event.message }, event.stageText, tweak = true))
                            }
                        }
                        is SseEvent.Result -> {
                            val bundleDir = ZipExtractor.extractBundle(
                                base64Bundle = event.bundle,
                                cacheDir = appContext.cacheDir
                            )
                            UnsentTweak.forget(appContext, projectId)
                            val notes = event.notes?.takeIf { it.hasContent }
                            val nextSteps = NextStepsParser.parse(event.nextSteps)
                            _uiState.update {
                                it.copy(
                                    isTweaking = false,
                                    tweakPhase = "",
                                    tweakTurns = markLastTweak(it.tweakTurns, true, notes = notes, nextSteps = nextSteps),
                                    tweakOutcome = if (notes != null || nextSteps.isNotEmpty()) TweakOutcome(notes = notes, nextSteps = nextSteps) else null,
                                    bundleDir = bundleDir,
                                    bundleBase64 = event.bundle,
                                    versionNumber = if (notes?.unchanged == true || it.versionNumber == 0) it.versionNumber else it.versionNumber + 1,
                                    openQuestions = when {
                                        event.openQuestions != null && event.openQuestions.isJsonArray -> OpenQuestionsParser.parse(event.openQuestions)
                                        openAnswer != null -> OpenQuestionsParser.withStatus(it.openQuestions, openAnswer.questionId, OpenQuestion.STATUS_ANSWERED)
                                        else -> it.openQuestions
                                    }
                                )
                            }
                            saveTurns()
                            com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.CHANGE, lastTweakSentAt())
                            if (notes?.unchanged != true) refreshVersionCount(projectId, atLeast = _uiState.value.versionNumber)
                            if (notes?.unchanged != true) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_CHANGE)
                        }
                        is SseEvent.Reply -> {
                            // A question about the app: answered in words, nothing changed.
                            UnsentTweak.forget(appContext, projectId)
                            com.kreativekoala.vibecoder.util.Trail.outcome(com.kreativekoala.vibecoder.util.Trail.CHANGE, com.kreativekoala.vibecoder.util.Trail.REPLY, lastTweakSentAt())
                            _uiState.update {
                                it.copy(
                                    isTweaking = false, tweakPhase = "",
                                    tweakTurns = markLastTweak(it.tweakTurns, true, reply = event.reply),
                                    tweakOutcome = TweakOutcome(reply = event.reply)
                                ).let(reopen)
                            }
                            saveTurns()
                        }
                        is SseEvent.Error -> {
                            if (event.projectGone) {
                                // The app was deleted elsewhere (404): never the raw "HTTP 404" text. Off the Apps list, this chat goes back
                                // to a blank composer, and the app-wide snackbar says "This app was deleted, so the change wasn't made."
                                UnsentTweak.forget(appContext, projectId)
                                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.CHANGE, lastTweakSentAt(), "project_gone")
                                com.kreativekoala.vibecoder.data.local.GoneProjects.markDeletedDuringChange(projectId)
                                newChat()
                                return@collect
                            }
                            // a dropped connection may be a change still building: it stays open, to be asked about on the next start
                            if (!event.connectionLost) UnsentTweak.settled(appContext, projectId)
                            com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.CHANGE, lastTweakSentAt(), changeErrorCode(event))
                            _uiState.update {
                                it.copy(
                                    isTweaking = false, tweakPhase = "", tweakTurns = markLastTweak(it.tweakTurns, false), tweakDraft = draft,
                                    errorMessage = if (event.systemBusy) null else if (event.httpStatus == 401) appContext.appString(R.string.err_sign_in_tweak) else if (event.rawHttp) appContext.appString(R.string.change_failed_unchanged) else event.error,
                                    showSystemBusyDialog = it.showSystemBusyDialog || event.systemBusy
                                ).let(reopen)
                            }
                            if (!event.connectionLost) saveTurns()
                        }
                    }
                }
            } catch (e: CancellationException) {
                // no spinner left behind ("Applying changes..." forever); the change itself stays to be asked about (UnsentTweak)
                _uiState.update { it.copy(isTweaking = false, tweakPhase = "") }
                throw e
            } catch (e: Exception) {
                UnsentTweak.settled(appContext, projectId)
                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.CHANGE, lastTweakSentAt(), com.kreativekoala.vibecoder.util.Trail.code(e))
                _uiState.update {
                    it.copy(isTweaking = false, tweakPhase = "", errorMessage = appContext.appString(R.string.err_tweak_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e)), tweakTurns = markLastTweak(it.tweakTurns, false), tweakDraft = draft).let(reopen)
                }
                saveTurns()
            }
        }
    }

    /**
     * An answer to an open question: an option tap ([optionId]) or typed words ([text]). The recommended option keeps the app as it
     * is (nothing is built); any other answer is a follow-up change through the change path, not counted against the change limit.
     */
    fun answerOpenQuestion(questionId: String, optionId: String? = null, text: String? = null) {
        val state = _uiState.value
        val q = state.openQuestions.firstOrNull { it.id == questionId && it.isOpen } ?: return
        if (state.isTweaking) return
        val projectId = state.savedProjectId ?: return
        val userId = authRepository.currentUser?.uid ?: return
        when (val plan = OpenQuestionsParser.plan(q, optionId, text) ?: return) {
            is OpenAnswerPlan.Change -> tweakProject(plan.label, via = OPEN_QUESTION_VIA, openAnswer = plan.answer)
            OpenAnswerPlan.Keep -> {
                _uiState.update { it.copy(openQuestions = OpenQuestionsParser.withStatus(it.openQuestions, q.id, OpenQuestion.STATUS_KEPT), openAnswerFailed = false) }
                viewModelScope.launch {
                    try {
                        val now = projectRepository.keepOpenQuestion(projectId, userId, q.id)
                        if (now.isNotEmpty()) _uiState.update { it.copy(openQuestions = now) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: retrofit2.HttpException) {
                        // 409: it was answered elsewhere (another device or the chat); it stays closed here
                        if (e.code() != 409) _uiState.update { it.copy(openQuestions = OpenQuestionsParser.withStatus(it.openQuestions, q.id, OpenQuestion.STATUS_OPEN), openAnswerFailed = true) }
                    } catch (e: Exception) {
                        Log.w("Create", "Keeping an open answer failed: ${e.message}")
                        _uiState.update { it.copy(openQuestions = OpenQuestionsParser.withStatus(it.openQuestions, q.id, OpenQuestion.STATUS_OPEN), openAnswerFailed = true) }
                    }
                }
            }
        }
    }

    /** The person emptied the change box: the words that did not go through are no longer wanted. */
    /** A change whose plan was cancelled: its words go back in the box, unsent. */
    fun restoreTweakDraft(words: String) {
        _uiState.update { it.copy(tweakDraft = words) }
    }

    fun dropTweakDraft() {
        _uiState.value.savedProjectId?.let { UnsentTweak.forget(appContext, it) }
        _uiState.update { it.copy(tweakDraft = null) }
    }

    fun dismissTweakOutcome() {
        _uiState.update { it.copy(tweakOutcome = null) }
    }

    private fun markLastTweak(turns: List<TweakTurn>, ok: Boolean, reply: String? = null, notes: BuildNotes? = null, nextSteps: List<NextStepItem> = emptyList()): List<TweakTurn> {
        if (!ok) com.kreativekoala.vibecoder.util.RatingQuiet.error("tweak_failed") // visible "tweak didn't go through": stay quiet for a while
        val i = turns.indexOfLast { it.done == null }
        return if (i < 0) turns else turns.toMutableList().also { it[i] = it[i].copy(done = ok, reply = reply, notes = notes, nextSteps = nextSteps) }
    }

    fun sendFeedback(rating: String) {
        val userId = authRepository.currentUser?.uid ?: return
        val userName = authRepository.currentUser?.displayName ?: "VibeBuild User"

        viewModelScope.launch {
            // Auto-save if needed
            var projectId = _uiState.value.savedProjectId
            if (projectId == null) {
                val currentState = _uiState.value
                val bundleBase64 = currentState.bundleBase64 ?: return@launch
                val title = currentState.prompt.trim()
                    .split("\\s+".toRegex())
                    .take(6)
                    .joinToString(" ")
                    .take(80)
                    .ifBlank { appContext.getString(R.string.create_default_project_title) }

                try {
                    projectId = projectRepository.saveProject(
                        title = title,
                        description = currentState.prompt,
                        bundle = bundleBase64,
                        creatorId = userId,
                        creatorName = userName,
                        initialPrompt = currentState.prompt
                    )
                    _uiState.update { it.copy(savedProjectId = projectId) }
                } catch (_: Exception) { return@launch }
            }

            if (projectId == null) return@launch

            try {
                projectRepository.sendFeedback(projectId, userId, rating)
                _uiState.update { it.copy(feedbackSent = rating) }
            } catch (_: Exception) {}
        }
    }

    fun showDeployDialog() {
        _uiState.update { it.copy(showDeployDialog = true) }
    }

    fun dismissDeployDialog() {
        _uiState.update { it.copy(showDeployDialog = false) }
    }

    private suspend fun deployWithRetry(projectId: String, userId: String, subdomain: String, via: String?, autoNameFrom: String?): com.kreativekoala.vibecoder.data.model.DeployResponse {
        var name = subdomain
        var attempts = 0
        while (true) {
            try {
                return deployRepository.deploy(projectId, userId, name, via)
            } catch (e: retrofit2.HttpException) {
                if (autoNameFrom != null && e.code() == 409 && ++attempts <= 3) name = NextStepSubdomain.candidate(autoNameFrom) else throw e
            }
        }
    }

    /** One tap: a name made from the app's own words plus a short random tail (a taken name is retried), then the normal publish. */
    fun publishOneTap(subdomain: String? = null) {
        val s = _uiState.value
        if (s.isDeploying || s.deployedUrl != null) return
        val words = s.chatPrompt.ifBlank { s.prompt }
        publishProject(subdomain ?: NextStepSubdomain.candidate(words), via = NextStep.VIA_NEXT_STEP, autoNameFrom = words)
    }

    /** "29 of 30 builds left today" on the Create screen; hidden (null) when the call fails. */
    fun loadBuildLimits() {
        viewModelScope.launch {
            val left = runCatching { projectRepository.getBuildLimits() }.getOrNull()?.let { BuildLimitsLine.from(it) }
            _uiState.update { it.copy(buildsLeft = left) }
        }
    }

    /** [autoNameFrom] set means the name was chosen for the person: if it is taken (HTTP 409) another is tried, up to three more times. */
    fun publishProject(subdomain: String, via: String? = NextStep.VIA_MANUAL, autoNameFrom: String? = null) {
        val publishStartedAt = System.currentTimeMillis()
        val currentState = _uiState.value
        val userId = authRepository.currentUser?.uid ?: run {
            _uiState.update { it.copy(showDeployDialog = false, errorMessage = appContext.appString(R.string.err_sign_in_changes)) }
            return
        }
        val userName = authRepository.currentUser?.displayName ?: "VibeBuild User"

        _uiState.update { it.copy(showDeployDialog = false, isDeploying = true) }

        viewModelScope.launch {
            try {
                // Save first if not already saved
                val projectId = currentState.savedProjectId ?: run {
                    val bundleBase64 = currentState.bundleBase64 ?: throw Exception("No bundle")
                    val title = currentState.prompt.trim()
                        .split("\\s+".toRegex())
                        .take(6)
                        .joinToString(" ")
                        .take(80)
                        .ifBlank { appContext.getString(R.string.create_default_project_title) }

                    _uiState.update { it.copy(isSaving = true) }
                    val id = projectRepository.saveProject(
                        title = title,
                        description = currentState.prompt,
                        bundle = bundleBase64,
                        creatorId = userId,
                        creatorName = userName,
                        initialPrompt = currentState.prompt
                    ) ?: throw Exception("Failed to save project")
                    _uiState.update { it.copy(isSaving = false, savedProjectId = id) }
                    id
                }

                // Deploy
                val response = deployWithRetry(projectId, userId, subdomain, via, autoNameFrom)
                _uiState.update {
                    it.copy(
                        isDeploying = false,
                        deployedUrl = response.url,
                        // an answer without a link published nothing: say so (the Publish button just came back before)
                        errorMessage = if (response.url == null) appContext.appString(R.string.err_deploy_retry) else it.errorMessage
                    )
                }
                if (response.url != null) com.kreativekoala.vibecoder.util.Trail.ok(com.kreativekoala.vibecoder.util.Trail.PUBLISH, publishStartedAt) else com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.PUBLISH, publishStartedAt, "no_url")
                if (response.url != null) noteSuccess(com.kreativekoala.vibecoder.util.EnjoyPrompt.PLACEMENT_AFTER_PUBLISH)
                // The link that opens the app without counting its creator as a visitor.
                val live = response.url
                if (live != null) {
                    val mine = runCatching { projectRepository.getVisits().byProject()[projectId] }.getOrNull()
                    _uiState.update { it.copy(ownerOpenUrl = OwnerLink.forUrl(live, mine)) }
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isDeploying = false,
                        isSaving = false,
                        errorMessage = appContext.getString(R.string.create_error_publish_failed, com.kreativekoala.vibecoder.util.FailureText.reason(appContext, e))
                    )
                }
                com.kreativekoala.vibecoder.util.Trail.failed(com.kreativekoala.vibecoder.util.Trail.PUBLISH, publishStartedAt, com.kreativekoala.vibecoder.util.Trail.code(e))
                RiskPrompts.onMoment(appContext, Moment.PUBLISH_FAILED)
            }
        }
    }
}

/** When the landing idea may start (kept apart so it is tested). */
internal object LandingIdeaPolicy {
    /** checkPendingGeneration follows a build started less than 10 minutes ago; the idea waits until then. */
    fun buildStillFollowed(pendingTimeMs: Long?, nowMs: Long): Boolean = pendingTimeMs != null && nowMs - pendingTimeMs < 10 * 60_000L
}
