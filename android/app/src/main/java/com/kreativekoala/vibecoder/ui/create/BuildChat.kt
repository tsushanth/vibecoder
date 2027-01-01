package com.kreativekoala.vibecoder.ui.create

import com.kreativekoala.vibecoder.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.BuildQuestion
import com.kreativekoala.vibecoder.data.model.OpenQuestion
import com.kreativekoala.vibecoder.data.model.OpenQuestionsParser
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.ui.apps.explore.ExploreListingSection
import com.kreativekoala.vibecoder.ui.apps.keys.AppKeysSection
import com.kreativekoala.vibecoder.ui.browse.classifyText
import com.kreativekoala.vibecoder.data.model.NextStepItem
import com.kreativekoala.vibecoder.ui.components.BuildNotesView
import com.kreativekoala.vibecoder.ui.nextstep.NextStep
import com.kreativekoala.vibecoder.ui.nextstep.NextStepCard
import com.kreativekoala.vibecoder.ui.nextstep.NextStepChips
import com.kreativekoala.vibecoder.ui.nextstep.NextStepChipsSpec
import com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents
import com.kreativekoala.vibecoder.ui.nextstep.NextStepSubdomain
import com.kreativekoala.vibecoder.ui.publish.PublishInfo
import com.kreativekoala.vibecoder.ui.publish.PublishLink
import com.kreativekoala.vibecoder.util.BuildStages
import kotlinx.coroutines.delay

private val Green = Color(0xFF34D399)
private val Red = Color(0xFFF87171)
// The label of each real build step (util/BuildStages.kt).
private fun stepLabel(step: BuildStages.Step): Int = when (step) {
    BuildStages.Step.Queued -> R.string.build_stage_queued
    BuildStages.Step.Generating -> R.string.build_phase_generate
    BuildStages.Step.Checking -> R.string.build_phase_validate
    BuildStages.Step.Repairing -> R.string.build_phase_fix
    BuildStages.Step.Done -> R.string.build_stage_done
}

/** Replit-Agent-style chat thread: prompt bubble, plan, streaming build progress, preview card, tweak composer. */
/** The finished card's title: a deck is not an app ("Your slides are ready"), a dashboard the neutral "Done". Kept after a relaunch. */
internal fun readyTitle(state: CreateUiState): Int =
    if (state.chatSlides) R.string.slides_ready else if (state.chatDash) R.string.build_stage_done else R.string.build_chat_ready_title

/** The finished card's "start over" button, in the same terms as [readyTitle]. */
internal fun startNewLabel(state: CreateUiState): Int =
    if (state.chatSlides) R.string.slides_start_new else if (state.chatDash) R.string.tab_create else R.string.build_chat_start_new

@Composable
fun BuildChatThread(
    state: CreateUiState,
    showUpsell: Boolean,
    onConfirmPlan: () -> Unit,
    onEditPrompt: () -> Unit,
    /** Build from the outline as the person changed it (plan first). */
    onConfirmEditedPlan: (com.kreativekoala.vibecoder.data.model.BuildPlan) -> Unit = {},
    /** Skip the plan while it is being written ("just build"). */
    onSkipPlan: () -> Unit = {},
    onCancel: () -> Unit,
    onOpenPreview: () -> Unit,
    onPublish: () -> Unit,
    onNewApp: () -> Unit,
    /** The text, and "suggestion" (static idea) or "next_step_chip" (server suggestion) when it came from one (null when typed). */
    onTweak: (String, String?) -> Unit,
    /** The person emptied the box that held a change which did not go through. */
    onDraftDropped: () -> Unit = {},
    /** Publish with a name chosen for the person (one tap): the subdomain shown on the card, so the link matches what was shown. */
    onPublishOneTap: (String) -> Unit,
    onUpgrade: () -> Unit,
    modifier: Modifier = Modifier,
    /** Shown under the progress card while a build runs (the "notify me" prompt). */
    whileBuilding: @Composable () -> Unit = {},
    /** The person's answer to a question: one of the options, or their own words. */
    onAnswerOption: (Int) -> Unit = {},
    onAnswerText: (String) -> Unit = {},
    /** After a message was answered in words: the next message is typed here (it is [CreateUiState.prompt]) and sent. */
    onPromptChange: (String) -> Unit = {},
    onSendPrompt: () -> Unit = {},
    /** An answer to an open question: (question id, option id or null, own words or null). */
    onOpenAnswer: (String, String?, String?) -> Unit = { _, _, _ -> },
    /** A dashboard's data was replaced: the new bundle, for the preview. */
    onDashReplaced: (String) -> Unit = {}
) {
    val scroll = rememberScrollState()
    val focus = remember { FocusRequester() }
    var tweakText by remember { mutableStateOf("") }
    var tweakCut by remember { mutableStateOf(false) } // the last edit did not fit (PromptLimit)
    val stage = state.chatStage
    // Next step after a build: the tweak idea the person tapped (so its send is marked as a suggestion), a nudge when the finished app
    // has sat unpublished for a while, and one "publish before you go?" question when they start a new app without publishing.
    var suggestedText by remember { mutableStateOf<String?>(null) }
    // The server's suggestion chips already tapped in this thread (a set is gone once used); a new build starts over.
    var usedChips by remember(state.buildProjectId) { mutableStateOf(emptySet<String>()) }
    val chipsProject = state.buildProjectId ?: state.savedProjectId ?: ""
    val sendChip: (String, Int, NextStepItem, String) -> Unit = { key, slot, item, text ->
        NextStepEvents.suggestTapped(slot, item.id)
        usedChips = usedChips + key
        onTweak(text, NextStep.VIA_CHIP) // the same path as the send button; the change box is left as it is
    }
    var nudge by remember(state.buildProjectId) { mutableStateOf(false) }
    // a deck or a dashboard is not an app: no app nudge, no "not published yet" line, no change ideas written for apps
    val notApp = state.chatSlides || state.chatDash
    var leaveAsked by remember(state.buildProjectId) { mutableStateOf(false) }
    var showLeave by remember { mutableStateOf(false) }
    // The name one-tap publish will use, chosen once per build so the link shown on the card and the "publish before you go?"
    // question is the one the app gets (unless it is taken, then the server's answer shows the new one).
    // From the project id, not random: this screen leaves composition while the preview or Present is open, and a saved random name
    // came back different each time (a deck's link went -zyvy, -540m, -vabe on 29 Dec).
    val plannedProject = state.buildProjectId ?: state.savedProjectId
    val plannedSubdomain = remember(plannedProject) {
        NextStepSubdomain.forProject(state.chatPrompt.ifBlank { state.prompt }, plannedProject)
    }
    val plannedLink = PublishLink.forSubdomain(plannedSubdomain)
    // A change that did not go through: its words come back to the box.
    LaunchedEffect(state.tweakDraft) {
        if (state.tweakDraft != null && tweakText.isBlank()) tweakText = state.tweakDraft
    }
    LaunchedEffect(state.buildProjectId, stage, state.deployedUrl) {
        // the nudge says "Your app is built": not for a deck
        if (stage == ChatStage.Ready && state.deployedUrl == null && !notApp) {
            delay(NextStep.NUDGE_AFTER_MS)
            nudge = true
        }
    }
    if (showLeave) {
        AlertDialog(
            onDismissRequest = { showLeave = false },
            title = { Text(stringResource(R.string.next_step_leave_title), color = TextPrimary) },
            text = {
                Column {
                    // "Your app is not published yet": a deck gets the title and the link only
                    if (!notApp) {
                        Text(stringResource(R.string.next_step_leave_body), color = TextSecondary)
                        Spacer(Modifier.height(10.dp))
                    }
                    // the security check only once there is code to check: asked while building it answered 503 (29 Dec)
                    PublishInfo(link = plannedLink, projectId = chipsProject.ifEmpty { null }?.takeIf { stage == ChatStage.Ready }, revision = state.tweakTurns.size)
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    showLeave = false
                    NextStepEvents.publishTapped(classifyText(state.chatPrompt), via = NextStep.VIA_NEXT_STEP)
                    onPublishOneTap(plannedSubdomain)
                }) { Text(stringResource(R.string.next_step_publish_button), color = VibePurple) }
            },
            dismissButton = {
                TextButton(onClick = { showLeave = false; onNewApp() }) { Text(stringResource(R.string.next_step_leave_skip), color = TextSecondary) }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    LaunchedEffect(stage, state.buildEvents.size, state.tweakTurns.size, state.tweakTurns.lastOrNull()?.done, state.buildPhase) {
        scroll.animateScrollTo(scroll.maxValue)
    }

    Column(modifier = modifier.fillMaxSize().imePadding()) {
        Column(
            modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Spacer(Modifier.height(8.dp))
            UserBubble(state.chatPrompt)

            state.buildPlan?.let { plan ->
                var editing by remember(plan) { mutableStateOf(false) }
                // a deck's outline: the slide titles, built with "Build slides"
                val planTitle = if (state.chatSlides) R.string.slides_outline_title else R.string.build_chat_plan_title
                val buildLabel = if (state.chatSlides) R.string.slides_build else R.string.build_chat_build_this
                if (editing && stage == ChatStage.PlanReady && com.kreativekoala.vibecoder.util.ParityFlags.PLAN_EDIT) AssistantCard {
                    Text(stringResource(planTitle), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(8.dp))
                    PlanEditor(plan, onBuild = { editing = false; onConfirmEditedPlan(it) }, onCancel = { editing = false },
                        buildLabel = if (state.chatSlides) R.string.slides_build else R.string.plan_edit_build)
                } else AssistantCard {
                    Text(stringResource(planTitle), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    if (plan.summary.isNotBlank()) {
                        Spacer(Modifier.height(6.dp)); Text(plan.summary, color = TextSecondary, fontSize = 14.sp)
                    }
                    plan.features.orEmpty().forEach {
                        Spacer(Modifier.height(4.dp)); Text("\u2022 $it", color = TextSecondary, fontSize = 13.sp)
                    }
                    if (plan.style.isNotBlank()) {
                        Spacer(Modifier.height(6.dp)); Text(stringResource(R.string.build_chat_style, plan.style), color = TextTertiary, fontSize = 12.sp)
                    }
                    if (stage == ChatStage.PlanReady) {
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = onConfirmPlan, colors = ButtonDefaults.buttonColors(containerColor = VibePurple)) { Text(stringResource(buildLabel)) }
                            OutlinedButton(onClick = onEditPrompt) { Text(stringResource(R.string.build_chat_edit_prompt), color = TextSecondary) }
                        }
                        if (com.kreativekoala.vibecoder.util.ParityFlags.PLAN_EDIT) {
                            TextButton(onClick = { editing = true }) { Text(stringResource(R.string.plan_edit_open), color = VibePurple) }
                        }
                    }
                }
            }

            if (stage == ChatStage.Planning) {
                AssistantCard {
                    WorkingLine(stringResource(R.string.build_chat_thinking))
                    if (com.kreativekoala.vibecoder.util.ParityFlags.PLAN_EDIT) {
                        TextButton(onClick = onSkipPlan) { Text(stringResource(R.string.plan_skip), color = VibePurple) }
                    }
                }
            }

            if (stage == ChatStage.Building || stage == ChatStage.Ready || stage == ChatStage.Failed) {
                ProgressCard(state)
            }

            if (stage == ChatStage.Building) whileBuilding()

            if (stage == ChatStage.Question) {
                state.buildQuestion?.let { question ->
                    QuestionCard(question, state.isAnswering, state.answerError, onAnswerOption, onAnswerText, onEditPrompt, onNewApp)
                }
            }

            if (stage == ChatStage.Answered) {
                state.chatReply?.let { reply ->
                    AssistantCard {
                        SelectionContainer { Text(reply, color = TextPrimary, fontSize = 14.sp) }
                        Spacer(Modifier.height(4.dp))
                        TextButton(onClick = onNewApp) { Text(stringResource(R.string.build_chat_new_app), color = TextSecondary) }
                    }
                }
            }

            if (stage == ChatStage.Failed) {
                AssistantCard {
                    Text(state.buildFailure ?: stringResource(R.string.build_chat_failed_default), color = Red, fontSize = 14.sp)
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = onEditPrompt, colors = ButtonDefaults.buttonColors(containerColor = VibePurple)) { Text(stringResource(R.string.build_chat_edit_retry)) }
                        OutlinedButton(onClick = onNewApp) { Text(stringResource(R.string.build_chat_new_app), color = TextSecondary) }
                    }
                }
            }

            if ((stage == ChatStage.Building || stage == ChatStage.Ready) && showUpsell) {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF6366F1).copy(alpha = 0.15f)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(Modifier.padding(12.dp)) {
                        Text(stringResource(R.string.build_chat_upsell_title), color = Color(0xFF818CF8), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(stringResource(R.string.build_chat_upsell_body), color = TextSecondary, fontSize = 12.sp)
                        Spacer(Modifier.height(8.dp))
                        Button(onClick = onUpgrade, colors = ButtonDefaults.buttonColors(containerColor = VibePurple)) { Text(stringResource(R.string.upgrade_to_pro)) }
                    }
                }
            }

            if (stage == ChatStage.Ready) {
                AssistantCard {
                    // a deck is not an app: "Your slides are ready"; a dashboard the neutral "Done" (instead of "Your app is ready")
                    Text(stringResource(readyTitle(state)), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(4.dp))
                    val hasPreview = state.bundleDir != null || state.previewUrl != null
                    Text(
                        if (hasPreview) stringResource(R.string.build_chat_saved_with_preview) else stringResource(R.string.build_chat_saved),
                        color = TextSecondary, fontSize = 13.sp
                    )
                    state.deployedUrl?.let { Spacer(Modifier.height(4.dp)); Text(stringResource(R.string.build_chat_published, it), color = Green, fontSize = 12.sp) }
                    Spacer(Modifier.height(10.dp))
                    if (hasPreview) {
                        Button(
                            onClick = onOpenPreview, modifier = Modifier.fillMaxWidth(),
                            colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
                        ) { Text(stringResource(R.string.build_chat_open_live_preview)) }
                        Spacer(Modifier.height(8.dp))
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = {}, enabled = false) { Text(stringResource(R.string.build_chat_saved_button)) }
                        OutlinedButton(onClick = onPublish, enabled = hasPreview) { Text(stringResource(R.string.publish), color = VibePurple) }
                        OutlinedButton(onClick = { focus.requestFocus() }) { Text(stringResource(R.string.build_chat_tweak), color = VibePurple) }
                    }
                    Spacer(Modifier.height(8.dp))
                    val telegramContext = androidx.compose.ui.platform.LocalContext.current
                    // Usage count: the "Continue on Telegram" button is shown once per finished build
                    LaunchedEffect(state.buildProjectId, state.savedProjectId) {
                        com.kreativekoala.vibecoder.ui.telegram.PromoEvents.impression(
                            com.kreativekoala.vibecoder.ui.telegram.PromoEvents.Surface.POST_BUILD,
                            key = state.buildProjectId ?: state.savedProjectId ?: "",
                        )
                    }
                    OutlinedButton(
                        onClick = { com.kreativekoala.vibecoder.ui.telegram.TelegramBot.open(telegramContext, com.kreativekoala.vibecoder.ui.telegram.TelegramBot.PAYLOAD_BUILD) },
                        modifier = Modifier.fillMaxWidth()
                    ) { Text(stringResource(R.string.telegram_continue), color = VibePurple) }
                    Spacer(Modifier.height(6.dp))
                    TextButton(onClick = { if (state.deployedUrl == null && !leaveAsked) { leaveAsked = true; showLeave = true } else onNewApp() }) { Text(stringResource(startNewLabel(state)), color = TextSecondary) }
                }

                // A deck: Present and the PowerPoint / PDF files (the section draws nothing unless the server says it is a deck)
                if (state.chatSlides) {
                    (state.savedProjectId ?: state.buildProjectId)?.let { id ->
                        com.kreativekoala.vibecoder.ui.apps.slides.SlidesSection(projectId = id, projectTitle = null, onPresent = onOpenPreview)
                    }
                }

                // A dashboard: Open dashboard (the live page once published, else the preview) and Replace data
                if (state.chatDash) {
                    state.savedProjectId?.let { id ->
                        val ctx = androidx.compose.ui.platform.LocalContext.current
                        com.kreativekoala.vibecoder.ui.apps.dash.DashSection(
                            projectId = id,
                            known = true,
                            onOpen = {
                                val live = state.deployedUrl
                                if (live != null) com.kreativekoala.vibecoder.util.TapFeedback.openUrl(ctx, live, "dash_open") else onOpenPreview()
                            },
                            onReplaced = onDashReplaced
                        )
                    }
                }

                // What the builder says about this build: what it does, what the build server tried on it, what to try yourself, a next step.
                if (state.buildNotes != null || state.buildSelfTest != null) {
                    AssistantCard { BuildNotesView(state.buildNotes ?: BuildNotes(), isChange = false, selfTest = state.buildSelfTest) }
                }

                // Choices the build made with a recommended default: keeping it changes nothing, another answer is a change.
                if (state.openQuestions.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    OpenQuestionCards(
                        questions = state.openQuestions,
                        busy = state.isTweaking || state.savedProjectId == null,
                        failed = state.openAnswerFailed,
                        onAnswer = onOpenAnswer
                    )
                }

                // Publish it (one tap to a link), then Tweak it (three ideas for this kind of app).
                val category = remember(state.chatPrompt) { classifyText(state.chatPrompt) }
                Spacer(Modifier.height(8.dp))
                NextStepCard(
                    category = category,
                    eventKey = state.buildProjectId ?: state.savedProjectId ?: "",
                    publishedUrl = state.deployedUrl,
                    isPublishing = state.isDeploying,
                    nudge = nudge,
                    onPublish = { NextStepEvents.publishTapped(category); onPublishOneTap(plannedSubdomain) },
                    plannedLink = plannedLink,
                    securityProjectId = chipsProject.ifEmpty { null },
                    securityRevision = state.tweakTurns.size,
                    onSecurityFix = if (state.isTweaking) null else { words -> onTweak(words, com.kreativekoala.vibecoder.ui.publish.PublishSafety.VIA_SECURITY_FIX) },
                    // a deck gets no change ideas: the static ones and the server's are written for apps ("Add a clear button and a dark mode").
                    // An empty set hides the whole "Tweak it" part; the change box below stays.
                    chips = if (notApp) NextStepChipsSpec(eventKey = "$chipsProject:build", items = emptyList(), enabled = false, onTap = { _, _, _ -> })
                    else if (state.buildNextSteps.isEmpty()) null else {
                        val key = "$chipsProject:build"
                        NextStepChipsSpec(
                            eventKey = key,
                            // only under the latest finished build: once a change was sent (or a chip tapped) they are old
                            items = if (state.tweakTurns.isEmpty() && key !in usedChips) state.buildNextSteps else emptyList(),
                            enabled = !state.isTweaking,
                            onTap = { slot, item, text -> sendChip(key, slot, item, text) }
                        )
                    },
                    onIdea = { slot, text ->
                        NextStepEvents.tweakTapped(category, slot)
                        tweakText = text
                        suggestedText = text
                        focus.requestFocus()
                    }
                )
                Spacer(Modifier.height(8.dp))

                // If the app needs keys (third-party APIs, Stripe) this card shows what is missing, open, right where the build ends;
                // it shows nothing for an app that needs none.
                (state.buildProjectId ?: state.savedProjectId)?.let { AppKeysSection(projectId = it) }

                // New builds are not shown on Explore until the creator turns this on
                (state.buildProjectId ?: state.savedProjectId)?.let {
                    Spacer(Modifier.height(8.dp))
                    ExploreListingSection(projectId = it)
                }

                state.tweakTurns.forEachIndexed { i, turn ->
                    UserBubble(turn.text)
                    AssistantCard {
                        val reply = turn.reply
                        when {
                            reply != null -> SelectionContainer { Text(reply, color = TextPrimary, fontSize = 14.sp) }
                            turn.done == null -> WorkingLine(state.tweakPhase.ifBlank { stringResource(R.string.build_chat_tweak_applying) })
                            turn.done == false -> Text(stringResource(R.string.build_chat_tweak_failed), color = Red, fontSize = 13.sp)
                            turn.changedApp -> Text(
                                // v1 is the first build; only changes that made a new version count
                                if (i == state.tweakTurns.lastIndex) stringResource(R.string.build_chat_tweak_done)
                                else stringResource(R.string.build_chat_tweak_done_version, 1 + state.tweakTurns.take(i + 1).count { it.changedApp }),
                                color = Green, fontSize = 13.sp
                            )
                            // else: nothing was changed, and the notes below say so
                        }
                        turn.notes?.let {
                            if (turn.changedApp) Spacer(Modifier.height(8.dp))
                            BuildNotesView(it, isChange = true)
                        }
                        val chipKey = "$chipsProject:turn$i:${turn.sentAtMs}"
                        if (!notApp && turn.done == true && i == state.tweakTurns.lastIndex && turn.nextSteps.isNotEmpty() && chipKey !in usedChips) {
                            Spacer(Modifier.height(12.dp))
                            NextStepChips(
                                eventKey = chipKey,
                                items = turn.nextSteps,
                                enabled = !state.isTweaking,
                                onTap = { slot, item, text -> sendChip(chipKey, slot, item, text) }
                            )
                        }
                        if (turn.changedApp && i == state.tweakTurns.lastIndex && (state.bundleDir != null || state.previewUrl != null)) {
                            TextButton(onClick = onOpenPreview) { Text(stringResource(R.string.build_chat_open_preview), color = VibePurple) }
                        }
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }

        // Bottom bar
        if (stage == ChatStage.Ready && (tweakCut || PromptLimit.nearLimit(tweakText.length))) PromptCounter(tweakText.length, tweakCut)
        when (stage) {
            ChatStage.Ready -> Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)
                    .clip(RoundedCornerShape(16.dp)).background(DarkSurfaceVariant)
                    .border(1.dp, DarkBorder, RoundedCornerShape(16.dp)).padding(start = 4.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextField(
                    value = tweakText,
                    onValueChange = {
                        val limited = PromptLimit.apply(tweakText, it)
                        tweakCut = limited.cut
                        tweakText = limited.text
                        if (limited.text.isBlank() && state.tweakDraft != null) onDraftDropped()
                    },
                    modifier = Modifier.weight(1f).focusRequester(focus),
                    placeholder = { Text(stringResource(R.string.build_chat_tweak_hint), color = TextTertiary) },
                    maxLines = 4,
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                        cursorColor = VibePurple, focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary
                    )
                )
                val canSend = tweakText.isNotBlank() && !state.isTweaking
                FilledIconButton(
                    onClick = { onTweak(tweakText, if (tweakText == suggestedText) NextStep.VIA_SUGGESTION else null); tweakText = ""; tweakCut = false; suggestedText = null }, enabled = canSend,
                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = VibePurple, disabledContainerColor = DarkSurfaceElevated)
                ) { Icon(Icons.Default.ArrowUpward, contentDescription = stringResource(R.string.build_chat_send_tweak), tint = if (canSend) TextPrimary else TextTertiary) }
            }
            ChatStage.Answered -> Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)
                    .clip(RoundedCornerShape(16.dp)).background(DarkSurfaceVariant)
                    .border(1.dp, DarkBorder, RoundedCornerShape(16.dp)).padding(start = 4.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextField(
                    value = state.prompt, onValueChange = onPromptChange,
                    modifier = Modifier.weight(1f),
                    placeholder = { Text(stringResource(R.string.answer_reply_hint), color = TextTertiary) },
                    maxLines = 4,
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                        cursorColor = VibePurple, focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary
                    )
                )
                val canSend = state.prompt.isNotBlank()
                FilledIconButton(
                    onClick = onSendPrompt, enabled = canSend,
                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = VibePurple, disabledContainerColor = DarkSurfaceElevated)
                ) { Icon(Icons.Default.ArrowUpward, contentDescription = stringResource(R.string.start_generating), tint = if (canSend) TextPrimary else TextTertiary) }
            }
            ChatStage.Building, ChatStage.Planning -> Box(Modifier.fillMaxWidth().padding(12.dp), contentAlignment = Alignment.Center) {
                OutlinedButton(onClick = onCancel) { Text(stringResource(R.string.build_chat_cancel), color = TextSecondary) }
            }
            else -> {}
        }
    }
}

/** The question a build came back with: one button per option (with what it will produce) and "Something else" for own words. */
@Composable
private fun QuestionCard(
    question: BuildQuestion,
    busy: Boolean,
    error: String?,
    onOption: (Int) -> Unit,
    onText: (String) -> Unit,
    onEditPrompt: () -> Unit,
    onNewApp: () -> Unit
) {
    var writing by remember(question) { mutableStateOf(false) }
    var own by remember(question) { mutableStateOf("") }
    AssistantCard {
        Text(question.question, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
        question.choices().forEachIndexed { i, option ->
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { onOption(i) }, enabled = !busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)) {
                Column(Modifier.fillMaxWidth()) {
                    Text(option.label, color = VibePurple, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    option.result?.takeIf { it.isNotBlank() }?.let { Text(it, color = TextSecondary, fontSize = 12.sp) }
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(onClick = { writing = true }, enabled = !busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)) {
            Text(stringResource(R.string.ask_something_else), color = VibePurple, modifier = Modifier.fillMaxWidth(), fontSize = 14.sp)
        }
        if (writing) {
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = own, onValueChange = { own = it.take(ANSWER_MAX_CHARS) }, modifier = Modifier.fillMaxWidth(), maxLines = 4,
                placeholder = { Text(stringResource(R.string.ask_own_hint), color = TextTertiary) },
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary, cursorColor = VibePurple)
            )
            Spacer(Modifier.height(8.dp))
            Button(onClick = { onText(own) }, enabled = !busy && own.isNotBlank(), colors = ButtonDefaults.buttonColors(containerColor = VibePurple)) {
                Text(stringResource(R.string.build_chat_build_this))
            }
        }
        if (busy) { Spacer(Modifier.height(8.dp)); LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = VibePurple, trackColor = DarkSurfaceElevated) }
        error?.let { Spacer(Modifier.height(8.dp)); Text(it, color = Red, fontSize = 13.sp) }
        Spacer(Modifier.height(4.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = onEditPrompt) { Text(stringResource(R.string.build_chat_edit_prompt), color = TextSecondary) }
            TextButton(onClick = onNewApp) { Text(stringResource(R.string.build_chat_new_app), color = TextSecondary) }
        }
    }
}

private const val ANSWER_MAX_CHARS = 1000

/** The build's open questions (1 to 3): each with the recommended answer marked and in use, other options, and own words where they fit. */
@Composable
private fun OpenQuestionCards(questions: List<OpenQuestion>, busy: Boolean, failed: Boolean, onAnswer: (String, String?, String?) -> Unit) {
    AssistantCard {
        Text(stringResource(R.string.open_questions_heading), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
        Spacer(Modifier.height(2.dp))
        Text(stringResource(R.string.open_questions_intro), color = TextSecondary, fontSize = 13.sp)
        questions.forEach { q ->
            Spacer(Modifier.height(12.dp))
            OpenQuestionCard(q, busy, onAnswer)
        }
        if (failed) { Spacer(Modifier.height(8.dp)); Text(stringResource(R.string.open_questions_failed), color = Red, fontSize = 13.sp) }
    }
}

@Composable
private fun OpenQuestionCard(q: OpenQuestion, busy: Boolean, onAnswer: (String, String?, String?) -> Unit) {
    var writing by remember(q.id) { mutableStateOf(false) }
    var own by remember(q.id) { mutableStateOf("") }
    Text(q.question, color = TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    when (q.status) {
        OpenQuestion.STATUS_KEPT -> Text(stringResource(R.string.open_questions_kept, q.usingNow), color = TextSecondary, fontSize = 13.sp)
        OpenQuestion.STATUS_CHANGING -> WorkingLine(stringResource(R.string.open_questions_changing))
        OpenQuestion.STATUS_ANSWERED -> Text(stringResource(R.string.open_questions_answered), color = Green, fontSize = 13.sp)
        else -> {
            Text(stringResource(R.string.open_questions_using_now, q.usingNow), color = TextTertiary, fontSize = 12.sp)
            q.options.forEach { option ->
                Spacer(Modifier.height(6.dp))
                OutlinedButton(onClick = { onAnswer(q.id, option.id, null) }, enabled = !busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)) {
                    Column(Modifier.fillMaxWidth()) {
                        Text(
                            if (option.recommended) stringResource(R.string.open_questions_recommended_label, option.label) else option.label,
                            color = VibePurple, fontWeight = FontWeight.SemiBold, fontSize = 14.sp
                        )
                        option.result.takeIf { it.isNotBlank() }?.let { Text(it, color = TextSecondary, fontSize = 12.sp) }
                    }
                }
            }
            q.free?.let { hint ->
                Spacer(Modifier.height(6.dp))
                if (!writing) {
                    TextButton(onClick = { writing = true }, enabled = !busy) { Text(stringResource(R.string.open_questions_type_own), color = VibePurple) }
                } else {
                    OutlinedTextField(
                        value = own, onValueChange = { own = it.take(OpenQuestionsParser.MAX_ANSWER_CHARS) }, modifier = Modifier.fillMaxWidth(), maxLines = 3,
                        placeholder = { Text(hint, color = TextTertiary) },
                        colors = OutlinedTextFieldDefaults.colors(focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary, cursorColor = VibePurple)
                    )
                    Spacer(Modifier.height(6.dp))
                    Button(onClick = { onAnswer(q.id, null, own) }, enabled = !busy && own.isNotBlank(), colors = ButtonDefaults.buttonColors(containerColor = VibePurple)) {
                        Text(stringResource(R.string.open_questions_send))
                    }
                }
            }
        }
    }
}

@Composable
private fun UserBubble(text: String) {
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        Text(
            text, color = TextPrimary, fontSize = 14.sp,
            modifier = Modifier.widthIn(max = 300.dp).clip(RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp))
                .background(VibePurple.copy(alpha = 0.85f)).padding(horizontal = 14.dp, vertical = 10.dp)
        )
    }
}

@Composable
private fun AssistantCard(content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(DarkSurfaceVariant)
            .border(1.dp, DarkBorder, RoundedCornerShape(16.dp)).padding(14.dp),
        content = content
    )
}

@Composable
private fun WorkingLine(text: String) {
    var dots by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) { while (true) { delay(400); dots = (dots + 1) % 4 } }
    Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = VibePurple)
        Spacer(Modifier.width(8.dp))
        Text(text.trimEnd('.', ' ') + ".".repeat(dots), color = TextPrimary, fontSize = 13.sp)
    }
}

@Composable
private fun ProgressCard(state: CreateUiState) {
    val stage = state.chatStage
    val building = stage == ChatStage.Building
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(building) { while (building) { now = System.currentTimeMillis(); delay(1000) } }
    val end = state.buildFinishedAtMs ?: now
    val elapsedLabel = BuildTimer.label(state.buildStartedAtMs, end)
    val outcome = when (stage) { ChatStage.Ready -> BuildStages.Outcome.Ready; ChatStage.Failed -> BuildStages.Outcome.Failed; else -> BuildStages.Outcome.Building }
    // Only steps the server reported; with no reported stage there are none, and the card only says it is working.
    val steps = BuildStages.steps(state.buildStage, state.buildRepaired, outcome)

    AssistantCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                when (stage) { ChatStage.Ready -> stringResource(R.string.build_chat_stage_complete); ChatStage.Failed -> stringResource(R.string.build_chat_stage_failed); else -> stringResource(R.string.build_chat_stage_building) },
                color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.weight(1f)
            )
            if (elapsedLabel != null) Text(elapsedLabel, color = TextTertiary, fontSize = 12.sp)
        }
        Spacer(Modifier.height(10.dp))
        steps.forEach { (step, stepState) ->
            val done = stepState == BuildStages.State.Done
            val active = stepState == BuildStages.State.Active
            val stopped = stepState == BuildStages.State.Stopped
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 3.dp)) {
                Icon(
                    if (done) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked, null,
                    tint = if (done) Green else if (stopped) Red else if (active) VibePurple else TextTertiary, modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(stringResource(stepLabel(step)), color = if (done || active || stopped) TextPrimary else TextTertiary, fontSize = 13.sp,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
            }
        }
        // While building, the newest line is already shown next to the spinner (WorkingLine): do not print it twice.
        val log = state.buildEvents.mapNotNull { it.message?.takeIf { m -> m.isNotBlank() } }
            .filterNot { building && it.trim() == state.buildDetail.trim() }.takeLast(5)
        if (log.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            log.forEach { Text(it, color = TextTertiary, fontSize = 12.sp, maxLines = 2) }
        }
        if (building) {
            Spacer(Modifier.height(10.dp))
            WorkingLine(state.buildDetail.ifBlank { stringResource(R.string.build_chat_working) })
        }
    }
}
