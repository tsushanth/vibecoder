package com.kreativekoala.vibecoder.ui.create

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.ui.paywall.GenerationLimit
import com.kreativekoala.vibecoder.util.Monetization
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.preview.LivePreviewScreen
import com.kreativekoala.vibecoder.ui.telegram.TelegramPromoCard
import com.kreativekoala.vibecoder.ui.theme.*

@Composable
fun CreateScreen(
    modifier: Modifier = Modifier,
    onNavigateToSubscriptions: () -> Unit = {},
    onNavigateToHardPaywall: () -> Unit = {},
    /** True while the app preview is on screen, so the host can give it the whole screen (no banners, no tab bar). */
    onPreviewShownChange: (Boolean) -> Unit = {},
    viewModel: CreateViewModel = hiltViewModel(),
    pushViewModel: PushViewModel = hiltViewModel()
) {
    val uiState by viewModel.uiState.collectAsState()
    // plan first for a long typed change (ParityFlags.PLAN_EDIT); anything else goes straight to tweakProject
    val gatedTweak = rememberChangePlanGate(
        projectId = uiState.savedProjectId,
        onTweak = { text, via -> viewModel.tweakProject(text, via) },
        onCancelled = { viewModel.restoreTweakDraft(it) }
    )
    // The view model outlives a language change; reload the idea chips and templates in the new language.
    // chips() also changes with the UI-only languages, so a switch between two of them reloads the chips as well.
    val appLanguage = com.kreativekoala.vibecoder.util.AppLanguage.chips()
    LaunchedEffect(appLanguage) { viewModel.onAppLanguage(appLanguage) }
    val context = LocalContext.current
    val (_, launchDictation) = com.kreativekoala.vibecoder.util.rememberSpeechRecognizer { spoken ->
        viewModel.updatePrompt(PromptLimit.withDictation(viewModel.uiState.value.prompt, spoken))
    }

    // Triggered when startGeneration() blocks the free-build cap. Navigates to
    // the non-dismissible paywall and immediately clears the flag — if the user
    // comes back without purchasing, the next generation attempt re-blocks and
    // re-fires this navigation.
    LaunchedEffect(uiState.showHardPaywall) {
        if (uiState.showHardPaywall) {
            onNavigateToHardPaywall()
            viewModel.onPaywallPurchaseSuccess()
        }
    }

    // No longer forcing screen on — if connection drops, we poll for the result

    var showSaveSuccess by remember { mutableStateOf(false) }
    // Image picker
    val imagePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent()
    ) { uri ->
        uri?.let {
            try {
                val bytes = context.contentResolver.openInputStream(it)?.use { s -> s.readBytes() }
                if (bytes != null) {
                    val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                    viewModel.setReferenceImage(base64)
                } else {
                    viewModel.setImageError()
                }
            } catch (_: Exception) {
                viewModel.setImageError()
            } catch (_: OutOfMemoryError) {
                viewModel.setImageError()
            }
        }
    }

    // "Attach a document": the system picker, no storage permission (SourceDocRules has the types; the name decides in the end)
    val documentPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let { viewModel.attachDocument(it) } }
    // "Attach a spreadsheet" for a dashboard: the same system picker (DashRules has the types; the name decides in the end)
    val dataPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let { viewModel.attachDataFile(it) } }
    // which modes the server offers, asked again each time this screen shows; both off = the screen as before
    LaunchedEffect(Unit) { viewModel.refreshModes() }

    // Show save success alert when project is saved
    var prevSaving by remember { mutableStateOf(false) }
    LaunchedEffect(uiState.isSaving) {
        if (prevSaving && !uiState.isSaving && uiState.savedProjectId != null) {
            showSaveSuccess = true
        }
        prevSaving = uiState.isSaving
    }

    if (uiState.showSystemBusyDialog) {
        AlertDialog(
            onDismissRequest = { viewModel.dismissSystemBusyDialog() },
            title = { Text(stringResource(R.string.create_busy_title)) },
            text = {
                Text(
                    if (Monetization.ALL_FREE) stringResource(R.string.create_busy_body_free)
                    else stringResource(R.string.create_busy_body_pro)
                )
            },
            confirmButton = {
                if (Monetization.ALL_FREE) {
                    TextButton(onClick = { viewModel.dismissSystemBusyDialog() }) { Text(stringResource(R.string.ok)) }
                } else {
                    TextButton(onClick = {
                        viewModel.dismissSystemBusyDialog()
                        onNavigateToSubscriptions()
                    }) {
                        Text(stringResource(R.string.create_busy_upgrade), color = VibePurple)
                    }
                }
            },
            dismissButton = {
                if (!Monetization.ALL_FREE) {
                    TextButton(onClick = { viewModel.dismissSystemBusyDialog() }) {
                        Text(stringResource(R.string.ok))
                    }
                }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    // Error dialog. Drawn before the preview branch below (which returns early), so a save, publish or change that fails while
    // the preview is open is shown there too, not only after the preview closes.
    if (uiState.errorMessage != null) {
        AlertDialog(
            onDismissRequest = { viewModel.clearError() },
            title = { Text(stringResource(R.string.error)) },
            text = { Text(uiState.errorMessage ?: "") },
            confirmButton = {
                if (uiState.urlBlocked) {
                    TextButton(onClick = { viewModel.stripUrlsAndStart() }) {
                        Text(stringResource(R.string.create_remove_links_and_build), color = VibePurple)
                    }
                } else {
                    TextButton(onClick = { viewModel.clearError() }) {
                        Text(stringResource(R.string.ok), color = VibePurple)
                    }
                }
            },
            dismissButton = if (uiState.urlBlocked) {
                {
                    TextButton(onClick = { viewModel.clearError() }) {
                        Text(stringResource(R.string.ok))
                    }
                }
            } else null,
            containerColor = DarkSurfaceVariant
        )
    }

    // Show preview overlay
    var showClosePublishPrompt by remember { mutableStateOf(false) }

    val previewShown = uiState.showPreview && (uiState.bundleDir != null || uiState.previewUrl != null)
    // Ratings: a finished build (activation), change or publish runs its success moment while the person is looking at the result:
    // the build's preview, or (for a change or publish) the preview or the finished build thread, calm and with nothing on top.
    // RatingKit decides whether to ask; then "Enjoying VibeBuild?" may show (EnjoyPrompt). Its answer never decides whether Play's
    // review card shows.
    com.kreativekoala.vibecoder.util.EnjoyMomentEffect(
        pending = uiState.pendingEnjoy,
        previewVisible = previewShown,
        resultVisible = uiState.chatStage == ChatStage.Ready,
        busy = uiState.isGenerating || uiState.isTweaking || uiState.isDeploying || uiState.isSaving || uiState.isAnswering,
        dialogOpen = uiState.showDeployDialog || showClosePublishPrompt || uiState.showHardPaywall,
        onResumed = {},
        onHandled = { viewModel.enjoyMomentHandled() },
    )
    val previewShownChange by rememberUpdatedState(onPreviewShownChange)
    DisposableEffect(previewShown) {
        previewShownChange(previewShown)
        onDispose { previewShownChange(false) }
    }

    if (previewShown) {
        val closePreview = {
            if (uiState.chatStage != ChatStage.Idle) {
                viewModel.closePreview()
            } else if (uiState.deployedUrl != null || uiState.savedProjectId != null) {
                // If already published or saved, just close
                viewModel.dismissPreview()
            } else {
                // Not saved or published — ask if they want to save/publish first
                showClosePublishPrompt = true
            }
        }
        // The tab bar is hidden while the preview is open: Back closes the preview instead of leaving the app.
        BackHandler(onBack = closePreview)
        Box(modifier = Modifier.fillMaxSize()) {
            LivePreviewScreen(
                bundleDir = uiState.bundleDir,
                previewUrl = if (uiState.bundleDir == null) uiState.previewUrl else null,
                onClose = closePreview,
                onSave = { viewModel.saveProject() },
                onPublish = { viewModel.showDeployDialog() },
                isSaving = uiState.isSaving,
                isSaved = uiState.savedProjectId != null,
                isDeploying = uiState.isDeploying,
                deployedUrl = uiState.deployedUrl,
                openUrl = uiState.ownerOpenUrl,
                showDeployDialog = uiState.showDeployDialog,
                onDeployConfirm = { subdomain -> viewModel.publishProject(subdomain) },
                onDeployDismiss = { viewModel.dismissDeployDialog() },
                onTweak = gatedTweak,
                onFixErrors = { desc, errors -> viewModel.tweakProject(desc, runtimeErrors = errors) },
                draftTweak = uiState.tweakDraft,
                onDraftDropped = { viewModel.dropTweakDraft() },
                isTweaking = uiState.isTweaking,
                tweakPhase = uiState.tweakPhase,
                onFeedback = { rating -> viewModel.sendFeedback(rating) },
                feedbackSent = uiState.feedbackSent,
                versionNumber = uiState.versionNumber,
                onVersionHistoryClick = uiState.savedProjectId?.let { id -> { viewModel.versionHistory.open(id) } },
                tweakOutcome = uiState.tweakOutcome,
                onTweakOutcomeDismissed = { viewModel.dismissTweakOutcome() },
                reportProjectId = uiState.savedProjectId,
                quickEdit = if (uiState.modes.quickEdit && uiState.savedProjectId != null) viewModel::quickEdit else null
            )

            // The version chip: the same history and restore as on the project page.
            val history by viewModel.versionHistory.state.collectAsState()
            if (history.open) {
                com.kreativekoala.vibecoder.ui.preview.VersionHistorySheet(
                    versions = history.versions,
                    isLoading = history.isLoading,
                    isReverting = history.isReverting,
                    onUseVersion = { sha -> viewModel.versionHistory.use(uiState.savedProjectId, sha) },
                    onDismiss = { viewModel.versionHistory.dismiss() },
                    projectId = uiState.savedProjectId
                )
            }
            val historyContext = LocalContext.current
            LaunchedEffect(history.failure) {
                val failure = history.failure ?: return@LaunchedEffect
                val text = if (failure == com.kreativekoala.vibecoder.ui.preview.VersionHistoryState.Failure.LOAD) R.string.err_versions_load else R.string.err_version_restore
                android.widget.Toast.makeText(historyContext, historyContext.getString(text), android.widget.Toast.LENGTH_LONG).show()
                viewModel.versionHistory.failureShown()
            }

            if (showSaveSuccess && uiState.deployedUrl == null) {
                AlertDialog(
                    onDismissRequest = { showSaveSuccess = false },
                    title = { Text(stringResource(R.string.create_save_dialog_title)) },
                    text = { Text(stringResource(R.string.create_save_dialog_message)) },
                    confirmButton = {
                        TextButton(onClick = { showSaveSuccess = false }) {
                            Text(stringResource(R.string.ok), color = VibePurple)
                        }
                    },
                    containerColor = DarkSurfaceVariant
                )
            }

            // Prompt to save before closing
            if (showClosePublishPrompt) {
                AlertDialog(
                    onDismissRequest = { showClosePublishPrompt = false },
                    title = { Text(stringResource(R.string.create_save_prompt_title), color = TextPrimary) },
                    text = { Text(stringResource(R.string.create_save_prompt_body), color = TextSecondary) },
                    confirmButton = {
                        TextButton(onClick = {
                            showClosePublishPrompt = false
                            viewModel.saveProject()
                        }) {
                            Text(stringResource(R.string.save), color = VibePurple)
                        }
                    },
                    dismissButton = {
                        TextButton(onClick = {
                            showClosePublishPrompt = false
                            viewModel.dismissPreview()
                        }) {
                            Text(stringResource(R.string.create_discard), color = TextSecondary)
                        }
                    },
                    containerColor = DarkSurfaceVariant
                )
            }
        }
        return
    }

    Box(modifier = modifier.fillMaxSize()) {
        if (uiState.chatStage != ChatStage.Idle) {
            val showUpsell = remember(uiState.chatStage) {
                GenerationLimit.showsUpsell(MainActivity.isPremiumUser(context), MainActivity.getGenerationCount(context))
            }
            BuildChatThread(
                state = uiState,
                showUpsell = showUpsell,
                onConfirmPlan = { viewModel.confirmPlan() },
                onConfirmEditedPlan = { viewModel.confirmEditedPlan(it) },
                onSkipPlan = { viewModel.skipPlan() },
                onEditPrompt = { viewModel.editPrompt() },
                onCancel = { viewModel.cancelGeneration() },
                onOpenPreview = { viewModel.openPreview() },
                onPublish = { viewModel.openPublish() },
                onDashReplaced = { viewModel.dashDataReplaced(it) },
                onNewApp = { viewModel.newChat() },
                onTweak = gatedTweak,
                onDraftDropped = { viewModel.dropTweakDraft() },
                onPublishOneTap = { viewModel.publishOneTap(it) },
                onUpgrade = onNavigateToSubscriptions,
                modifier = Modifier,
                whileBuilding = { NotifyWhenReady(onAllowed = pushViewModel::onNotificationsAllowed) },
                onAnswerOption = { viewModel.answerOption(it) },
                onAnswerText = { viewModel.answerText(it) },
                onPromptChange = { viewModel.updatePrompt(it) },
                onSendPrompt = { viewModel.startGeneration() },
                onOpenAnswer = { id, option, text -> viewModel.answerOpenQuestion(id, option, text) }
            )
        } else {
        // Input mode
        Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp)
            ) {
                Spacer(modifier = Modifier.height(16.dp))

                // Greeting
                Text(
                    text = stringResource(R.string.create_title),
                    style = MaterialTheme.typography.headlineMedium,
                    color = TextPrimary,
                    fontWeight = FontWeight.Bold
                )

                Spacer(modifier = Modifier.height(4.dp))

                Text(
                    text = stringResource(R.string.create_subtitle),
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondary
                )

                Spacer(modifier = Modifier.height(24.dp))

                // App, Slides or Dashboard: each only while the server offers it
                if (uiState.modes.slides || uiState.modes.dataDash) {
                    OutputPicker(
                        slidesOffered = uiState.modes.slides, dashOffered = uiState.modes.dataDash,
                        slides = uiState.slidesMode, dash = uiState.dashMode,
                        onApp = { viewModel.setSlidesMode(false); viewModel.setDashMode(false) },
                        onSlides = { viewModel.setSlidesMode(true) },
                        onDash = { viewModel.setDashMode(true) }
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                }

                // Composer: input, attachments and send live in one card
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(DarkSurfaceVariant)
                        .border(1.dp, DarkBorder, RoundedCornerShape(16.dp))
                        .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 8.dp)
                ) {
                    TextField(
                        value = uiState.prompt,
                        onValueChange = { viewModel.updatePrompt(it) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 120.dp),
                        placeholder = {
                            Text(
                                text = stringResource(
                                    when {
                                        uiState.dashMode -> R.string.create_dash_hint
                                        uiState.slidesMode -> R.string.create_slides_hint
                                        else -> R.string.create_prompt_placeholder
                                    }
                                ),
                                color = TextTertiary
                            )
                        },
                        colors = TextFieldDefaults.colors(
                            focusedContainerColor = Color.Transparent,
                            unfocusedContainerColor = Color.Transparent,
                            focusedIndicatorColor = Color.Transparent,
                            unfocusedIndicatorColor = Color.Transparent,
                            cursorColor = VibePurple,
                            focusedTextColor = TextPrimary,
                            unfocusedTextColor = TextPrimary
                        )
                    )

                    PromptCounter(uiState.prompt.length, uiState.promptCut)

                    // Reference image preview
                    val referenceImage = uiState.referenceImageBase64
                    if (referenceImage != null) {
                        val thumbHeightPx = with(LocalDensity.current) { 120.dp.roundToPx() }
                        val thumbnail = remember(referenceImage, thumbHeightPx) {
                            ReferenceThumbnail.decode(referenceImage, thumbHeightPx)
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(120.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(DarkBackground)
                        ) {
                            if (thumbnail != null) {
                                androidx.compose.foundation.Image(
                                    bitmap = thumbnail,
                                    contentDescription = stringResource(R.string.create_cd_reference_image),
                                    modifier = Modifier.fillMaxSize(),
                                    contentScale = ContentScale.Fit
                                )
                            }
                            IconButton(
                                onClick = { viewModel.setReferenceImage(null) },
                                modifier = Modifier.align(Alignment.TopEnd)
                            ) {
                                Icon(
                                    Icons.Default.Close,
                                    contentDescription = stringResource(R.string.create_cd_remove_image),
                                    tint = TextPrimary
                                )
                            }
                        }
                    }

                    // The attached document: its name, and a way to take it off
                    if (!uiState.dashMode) uiState.sourceDoc?.let { doc ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(DarkBackground)
                                .padding(start = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(Icons.Default.Description, contentDescription = null, tint = TextSecondary, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(doc.name, color = TextPrimary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            IconButton(onClick = { viewModel.removeDocument() }) {
                                Icon(Icons.Default.Close, contentDescription = stringResource(R.string.app_keys_remove), tint = TextPrimary)
                            }
                        }
                    }

                    // The attached spreadsheet (Dashboard): its name, and a way to take it off
                    if (uiState.dashMode) uiState.dataFile?.let { file ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(DarkBackground)
                                .padding(start = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(Icons.Default.TableChart, contentDescription = null, tint = TextSecondary, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(file.name, color = TextPrimary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            IconButton(onClick = { viewModel.removeDataFile() }) {
                                Icon(Icons.Default.Close, contentDescription = stringResource(R.string.app_keys_remove), tint = TextPrimary)
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row {
                            IconButton(onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "create_image") { imagePickerLauncher.launch("image/*") } }) {
                                Icon(
                                    Icons.Default.AttachFile,
                                    contentDescription = stringResource(R.string.create_cd_attach_image),
                                    tint = TextSecondary
                                )
                            }

                            // Mic button: dictation is added after what is typed, within the prompt limit.
                            IconButton(onClick = launchDictation) {
                                Icon(
                                    Icons.Default.Mic,
                                    contentDescription = stringResource(R.string.create_cd_voice_input),
                                    tint = TextSecondary
                                )
                            }
                        }

                        FilledIconButton(
                            onClick = { viewModel.startGeneration() },
                            enabled = uiState.prompt.isNotBlank(),
                            colors = IconButtonDefaults.filledIconButtonColors(
                                containerColor = VibePurple,
                                disabledContainerColor = DarkSurfaceElevated
                            )
                        ) {
                            Icon(
                                Icons.Default.ArrowUpward,
                                contentDescription = stringResource(R.string.start_generating),
                                tint = if (uiState.prompt.isNotBlank()) TextPrimary else TextTertiary
                            )
                        }
                    }
                }

                // "Attach a spreadsheet": a dashboard is built from one (only in Dashboard mode)
                if (uiState.dashMode) {
                    Spacer(modifier = Modifier.height(8.dp))
                    TextButton(
                        onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "create_spreadsheet") { dataPickerLauncher.launch(com.kreativekoala.vibecoder.data.repository.DashRules.PICKER_TYPES) } },
                        contentPadding = PaddingValues(horizontal = 4.dp)
                    ) {
                        Icon(Icons.Default.TableChart, contentDescription = null, tint = VibePurple, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.dash_file_attach), color = VibePurple)
                    }
                    Text(
                        text = stringResource(R.string.dash_file_hint),
                        color = TextTertiary,
                        fontSize = 12.sp,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)
                    )
                }

                // "Attach a document": only while the server offers it (a dashboard is built from its spreadsheet instead)
                if (uiState.modes.sourceDoc && !uiState.dashMode) {
                    Spacer(modifier = Modifier.height(8.dp))
                    TextButton(
                        onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "create_document") { documentPickerLauncher.launch(com.kreativekoala.vibecoder.data.repository.SourceDocRules.PICKER_TYPES) } },
                        contentPadding = PaddingValues(horizontal = 4.dp)
                    ) {
                        Icon(Icons.Default.Description, contentDescription = null, tint = VibePurple, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.source_doc_attach), color = VibePurple)
                    }
                    Text(
                        text = stringResource(R.string.source_doc_hint),
                        color = TextTertiary,
                        fontSize = 12.sp,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)
                    )
                }

                // Today's builds in plain words; asked again each time this screen comes back (after a build), hidden on error
                LaunchedEffect(Unit) { viewModel.loadBuildLimits() }
                uiState.buildsLeft?.let { b ->
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = stringResource(R.string.create_builds_left_today, b.left, b.limit),
                        color = TextSecondary,
                        fontSize = 12.sp,
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                Spacer(modifier = Modifier.height(16.dp))

                // Build from Telegram: the one Telegram promotion on this screen (the top banner stays off on the Create tab).
                // Not before the first build on this install: 9 of the 19 new users who tapped it before building never built (12-27).
                if (CreatePromo.showTelegramCard(MainActivity.getGenerationCount(context))) {
                    TelegramPromoCard()
                    Spacer(modifier = Modifier.height(24.dp))
                }

                // Templates: curated starter projects (same 30 the iOS catalog
                // ships). Tapping one seeds the prompt with its description.
                if (uiState.templates.isNotEmpty()) {
                    TemplateRow(
                        templates = uiState.templates,
                        onTemplateClick = { viewModel.selectTemplate(it) }
                    )
                    Spacer(modifier = Modifier.height(24.dp))
                }

                // Suggestion chips
                SuggestionChips(
                    suggestions = uiState.suggestions,
                    onSuggestionClick = { suggestion ->
                        com.kreativekoala.vibecoder.analytics.ActivationSteps.tap(com.kreativekoala.vibecoder.analytics.ActivationSteps.STARTER_TAP)
                        viewModel.updatePrompt(suggestion.prompt)
                    },
                    isLoadingSuggestions = uiState.isLoadingSuggestions,
                    onSuggestNewIdeas = { viewModel.suggestNewIdeas() }
                )

                Spacer(modifier = Modifier.height(32.dp))
            }
        }
    }
}

/** App, Slides or Dashboard: what the next build makes. Each choice only while the server offers it. */
@Composable
private fun OutputPicker(
    slidesOffered: Boolean, dashOffered: Boolean, slides: Boolean, dash: Boolean,
    onApp: () -> Unit, onSlides: () -> Unit, onDash: () -> Unit
) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = VibePurple.copy(alpha = 0.25f),
            selectedLabelColor = TextPrimary,
            labelColor = TextSecondary
        )
        FilterChip(selected = !slides && !dash, onClick = onApp, label = { Text(stringResource(R.string.create_mode_app)) }, colors = colors)
        if (slidesOffered) FilterChip(selected = slides, onClick = onSlides, label = { Text(stringResource(R.string.create_mode_slides)) }, colors = colors)
        if (dashOffered) FilterChip(selected = dash, onClick = onDash, label = { Text(stringResource(R.string.create_mode_dashboard)) }, colors = colors)
    }
}

/** How much of the description limit is used, and a plain note when something did not fit. */
@Composable
internal fun PromptCounter(length: Int, cut: Boolean) {
    val full = length >= PromptLimit.MAX_CHARS
    Column(modifier = Modifier.fillMaxWidth().padding(end = 8.dp), horizontalAlignment = Alignment.End) {
        Text(
            text = stringResource(R.string.create_prompt_counter, length, PromptLimit.MAX_CHARS),
            style = MaterialTheme.typography.bodySmall,
            color = if (full) MaterialTheme.colorScheme.error else TextTertiary
        )
        if (cut) {
            Text(
                text = stringResource(R.string.create_prompt_limit, PromptLimit.MAX_CHARS),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }
            )
        }
    }
}


/** The Telegram card on the Create screen shows once this install has started a build. */
internal object CreatePromo {
    fun showTelegramCard(buildsStarted: Int): Boolean = buildsStarted > 0
}
