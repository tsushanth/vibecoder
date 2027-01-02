package com.kreativekoala.vibecoder.ui.preview

import com.kreativekoala.vibecoder.ui.apps.share.FirstVisitorKit
import android.content.Intent
import android.net.Uri
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Flag
import androidx.compose.material.icons.filled.OpenInBrowser
import androidx.compose.material.icons.filled.Publish
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.ui.create.PromptCounter
import com.kreativekoala.vibecoder.ui.create.PromptLimit
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper
import com.kreativekoala.vibecoder.ui.components.TweakOutcomeCard
import com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.util.CopyFeedback
import com.kreativekoala.vibecoder.util.rememberSpeechRecognizer
import java.io.File

/** Test tag of the app's own web view in the preview (layout tests). */
const val PREVIEW_WEB_TAG = "preview_web"

/** Test tags of the version chip and the overflow menu (layout tests). */
const val VERSION_CHIP_TAG = "version_chip"
const val PREVIEW_MENU_TAG = "preview_menu"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LivePreviewScreen(
    bundleDir: File? = null,
    previewUrl: String? = null,
    onClose: () -> Unit,
    onSave: () -> Unit,
    onPublish: () -> Unit,
    isSaving: Boolean,
    isSaved: Boolean,
    isDeploying: Boolean,
    deployedUrl: String?,
    showDeployDialog: Boolean,
    onDeployConfirm: (String) -> Unit,
    onDeployDismiss: () -> Unit,
    /** The text, and "suggestion" when it is the [initialTweak] idea left unchanged, "next_step_chip" for a suggestion chip (null when typed). */
    onTweak: (String, String?) -> Unit = { _, _ -> },
    /** A suggested tweak to put in the change box when the screen opens (the next-step ideas). The bar opens with it. */
    initialTweak: String? = null,
    /** Words of a change that did not go through: put back in the box, and reported when the person empties it. */
    draftTweak: String? = null,
    onDraftDropped: () -> Unit = {},
    isTweaking: Boolean = false,
    tweakPhase: String = "",
    onFeedback: (String) -> Unit = {},
    feedbackSent: String? = null,
    versionNumber: Int = 0,
    /** The version chip opens the history; without it the chip is only a label. */
    onVersionHistoryClick: (() -> Unit)? = null,
    /** [deployedUrl] as its creator should open it, so the visit is not counted. The plain address is what is shown and shared. */
    openUrl: String? = null,
    /** What the last change came back with: an answer in words, or the builder's notes. */
    tweakOutcome: TweakOutcome? = null,
    onTweakOutcomeDismissed: () -> Unit = {},
    /** "Fix this" on errors the app threw here: the change to send, and the errors. Without it none are collected. */
    onFixErrors: ((String, List<String>) -> Unit)? = null,
    /** The saved project shown here: with it the menu offers Report (Play's AI-generated content policy). */
    reportProjectId: String? = null,
    /** Where the report was sent from (ContentReport.SURFACE_*). */
    reportSurface: String = com.kreativekoala.vibecoder.ui.report.ContentReport.SURFACE_PREVIEW,
    /** Quick edit (only while GET api/projects/modes says quickEdit): saves the panel's text, colour and size edits without AI and
     *  gives the result; the caller updates the stored bundle before it returns. Null = visual edit exactly as before. */
    quickEdit: (suspend (com.kreativekoala.vibecoder.data.model.QuickEditRequest) -> QuickEditResult)? = null
) {
    var showReport by remember { mutableStateOf(false) }
    var menuOpen by remember { mutableStateOf(false) }
    if (showReport && reportProjectId != null) {
        com.kreativekoala.vibecoder.ui.report.ReportContentDialog(projectId = reportProjectId, surface = reportSurface, onDismiss = { showReport = false })
    }
    var reloadTrigger by remember { mutableIntStateOf(0) }
    // what the app on screen has thrown; a reload or a new build starts clean
    var runtimeErrors by remember(bundleDir?.absolutePath, previewUrl, reloadTrigger) { mutableStateOf(emptyList<String>()) }
    var errorsPutAway by remember(bundleDir?.absolutePath, previewUrl, reloadTrigger) { mutableStateOf(false) } // a repeating error must not bring the card back
    val onRuntimeError: ((String) -> Unit)? = if (onFixErrors == null) null else { error -> runtimeErrors = PreviewErrors.add(runtimeErrors, error) }
    var subdomain by remember { mutableStateOf("") }
    var tweakText by remember { mutableStateOf(initialTweak.orEmpty()) }
    var tweakCut by remember { mutableStateOf(false) } // the last edit did not fit (PromptLimit)
    var showTweakBar by remember { mutableStateOf(initialTweak != null) }
    // Visual edit: Select, then a tap on the page picks an element for the panel above the change box (ParityFlags.VISUAL_EDIT, owner only)
    val visualEdit = com.kreativekoala.vibecoder.util.ParityFlags.VISUAL_EDIT && onFixErrors != null
    // a picture with the next change (ParityFlags.TWEAK_PICTURE, owner only); it never outlives this screen
    val tweakPicture = com.kreativekoala.vibecoder.util.ParityFlags.TWEAK_PICTURE && onFixErrors != null
    var pictureProblem by remember { mutableStateOf<com.kreativekoala.vibecoder.util.TweakPicture.Problem?>(null) }
    val pickPicture = rememberTweakPicturePicker { pictureProblem = it }
    DisposableEffect(Unit) { onDispose { com.kreativekoala.vibecoder.util.TweakPicture.clear() } }
    // A new page clears the pick, except the reload after a quick edit: the panel stays (Saved, Undo) while a pick is shown in quick
    // edit mode. Without quick edit the key changes with every reload, as before.
    val pickHold = remember { PickHold() }
    val pickKey = remember(bundleDir?.absolutePath, previewUrl, reloadTrigger) { if (!pickHold.hold) pickHold.key = Any(); pickHold.key }
    var picking by remember(pickKey) { mutableStateOf(false) }
    var picked by remember(pickKey) { mutableStateOf<PickedElement?>(null) }
    SideEffect { pickHold.hold = quickEdit != null && visualEdit && picked != null }
    val onPick: ((PickedElement) -> Unit)? = if (visualEdit) { el -> picked = el; picking = false; showTweakBar = true } else null
    val tweakFocusRequester = remember { FocusRequester() }
    val context = LocalContext.current
    val clipboardManager = LocalClipboardManager.current

    LaunchedEffect(Unit) { FirebaseAnalyticsHelper.logLivePreviewOpened() }

    // A page that did not load is counted as before, and now also said (the web view's own error page, or a blank one for a
    // certificate error, gave no next step).
    val onLoadOutcome: (String?) -> Unit = remember(context) {
        { kind ->
            PreviewLoadReport.report(kind)
            if (kind != null) com.kreativekoala.vibecoder.util.TapFeedback.show(context, R.string.tap_preview_load_failed)
        }
    }

    // Voice input
    val (_, launchSpeech) = rememberSpeechRecognizer { spokenText ->
        val limited = PromptLimit.apply("", spokenText)
        tweakText = limited.text
        tweakCut = limited.cut
        showTweakBar = true
    }

    // Auto-focus tweak field when bar opens
    LaunchedEffect(showTweakBar) {
        if (showTweakBar) {
            tweakFocusRequester.requestFocus()
        }
    }

    // Collapse tweak bar when tweak finishes + force-reload the WebView so
    // the new bundle is fetched. WebView caches HTML aggressively; without
    // a manual reload it keeps showing the pre-tweak content even though
    // the server has redeployed.
    var wasTweaking by remember { mutableStateOf(false) }
    LaunchedEffect(isTweaking) {
        if (isTweaking) {
            wasTweaking = true
        } else if (wasTweaking) {
            // tweak just transitioned true → false: success path.
            wasTweaking = false
            // An answer in words changed nothing: keep the app as the person left it, and the box open to reply.
            if (tweakOutcome?.reply == null) {
                reloadTrigger++
                if (showTweakBar && tweakText.isBlank()) {
                    showTweakBar = false
                }
            }
        }
    }

    // A change that did not go through: its words come back to the box (declared after the collapse above so it wins).
    LaunchedEffect(draftTweak) {
        if (draftTweak != null && tweakText.isBlank()) {
            tweakText = draftTweak
            showTweakBar = true
        }
    }

    // Post-publish celebration sheet — only fires when deploy transitions null→non-null
    val deployedUrlAtEntry = remember { deployedUrl }
    var showPublishSheet by remember { mutableStateOf(false) }
    LaunchedEffect(deployedUrl) {
        if (deployedUrl != null && deployedUrlAtEntry == null) {
            showPublishSheet = true
        }
    }

    if (showPublishSheet && deployedUrl != null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { showPublishSheet = false },
            sheetState = sheetState,
            containerColor = DarkSurfaceVariant
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = "🎉",
                    style = MaterialTheme.typography.displaySmall
                )
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.publish_sheet_title),
                    style = MaterialTheme.typography.headlineSmall,
                    color = TextPrimary,
                    fontWeight = FontWeight.Bold
                )
                Spacer(modifier = Modifier.height(8.dp))
                // the address itself opens it too, like the button below (a link that ignored taps)
                PublishedLink(
                    url = deployedUrl,
                    onOpen = { com.kreativekoala.vibecoder.util.TapFeedback.openUrl(context, openUrl ?: deployedUrl, "publish_sheet_link") }
                )
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.publish_visibility_link),
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondary,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center
                )
                Spacer(modifier = Modifier.height(24.dp))

                // Open in Browser
                Button(
                    onClick = {
                        com.kreativekoala.vibecoder.util.TapFeedback.openUrl(context, openUrl ?: deployedUrl, "publish_sheet_open")
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                    contentPadding = PaddingValues(vertical = 14.dp)
                ) {
                    Icon(Icons.Default.OpenInBrowser, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(stringResource(R.string.publish_sheet_open_browser), fontWeight = FontWeight.SemiBold)
                }

                Spacer(modifier = Modifier.height(8.dp))

                // Share
                val shareText = stringResource(R.string.publish_sheet_share_text, com.kreativekoala.vibecoder.ui.apps.share.ShareLinks.tagged(deployedUrl, com.kreativekoala.vibecoder.ui.apps.share.ShareLinks.SRC_SHARE))
                val shareLabel = stringResource(R.string.share)
                OutlinedButton(
                    onClick = {
                        if (com.kreativekoala.vibecoder.util.TapFeedback.shareText(context, shareText, shareLabel, "publish_sheet_share")) FirebaseAnalyticsHelper.logProjectShared()
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, VibePurple),
                    contentPadding = PaddingValues(vertical = 14.dp)
                ) {
                    Icon(Icons.Default.Share, contentDescription = null, tint = VibePurple, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(stringResource(R.string.publish_sheet_share), color = VibePurple, fontWeight = FontWeight.SemiBold)
                }

                Spacer(modifier = Modifier.height(20.dp))
                // just published: no visits yet, so only the QR code and the WhatsApp / Telegram buttons
                FirstVisitorKit(url = deployedUrl, visits = null, showVisits = false)

                Spacer(modifier = Modifier.height(16.dp))

                TextButton(onClick = { showPublishSheet = false }) {
                    Text(stringResource(R.string.publish_sheet_done), color = TextSecondary)
                }
            }
        }
    }

    // Deploy subdomain dialog
    if (showDeployDialog) {
        AlertDialog(
            onDismissRequest = onDeployDismiss,
            title = { Text(stringResource(R.string.preview_deploy_dialog_title), color = TextPrimary) },
            text = {
                Column {
                    Text(
                        stringResource(R.string.preview_deploy_dialog_message),
                        color = TextSecondary,
                        style = MaterialTheme.typography.bodyMedium
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    OutlinedTextField(
                        value = subdomain,
                        onValueChange = { subdomain = it.lowercase().filter { c -> c in 'a'..'z' || c in '0'..'9' || c == '-' } }, // ASCII only: the server rejects anything else
                        placeholder = { Text(stringResource(R.string.preview_deploy_placeholder), color = TextTertiary) },
                        suffix = { Text(stringResource(R.string.preview_deploy_domain_suffix), color = TextSecondary) },
                        singleLine = true,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = VibePurple,
                            unfocusedBorderColor = DarkBorder,
                            focusedContainerColor = DarkSurfaceVariant,
                            unfocusedContainerColor = DarkSurfaceVariant,
                            cursorColor = VibePurple,
                            focusedTextColor = TextPrimary,
                            unfocusedTextColor = TextPrimary
                        ),
                        shape = RoundedCornerShape(12.dp)
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = { onDeployConfirm(subdomain) },
                    enabled = subdomain.length >= 3,
                    colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
                ) {
                    Text(stringResource(R.string.publish))
                }
            },
            dismissButton = {
                TextButton(onClick = onDeployDismiss) {
                    Text(stringResource(R.string.cancel), color = TextSecondary)
                }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(DarkBackground)
            .statusBarsPadding()
            .navigationBarsPadding()
            // The activity is edge-to-edge, so adjustResize does not shrink the window: the keyboard has to be taken off here. On the
            // whole column (not only the change box) so that a keyboard opened by a field inside the app's own page also shrinks the
            // WebView, which then scrolls that field into view, and the change bar stays above the keyboard. Adds only what the
            // keyboard covers beyond the navigation bar.
            .imePadding()
    ) {
        // Top bar
        TopAppBar(
            title = {
                // The version chip is measured first and never wraps; the title takes what is left and ends in "..." on a narrow
                // screen (1080 px phones put "v" over "3" and pushed the history icon out before 2.8.3).
                // With large text or display size (the S22 under test: 360 dp wide, 1.3x text) the title would shrink to "P...": with the
                // chip shown it is left out below 150 dp, and the chip alone says which version this is.
                BoxWithConstraints {
                    val showTitle = versionNumber <= 0 || maxWidth >= 150.dp
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (showTitle) {
                            Text(
                                text = stringResource(R.string.preview_screen_title),
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                        }
                        if (versionNumber > 0) {
                            if (showTitle) Spacer(modifier = Modifier.width(8.dp))
                            Surface(
                                color = VibePurple.copy(alpha = 0.2f),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.testTag(VERSION_CHIP_TAG).then(if (onVersionHistoryClick != null) Modifier.clickable { onVersionHistoryClick() } else Modifier)
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = "v$versionNumber",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = VibePurple,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        softWrap = false
                                    )
                                    if (onVersionHistoryClick != null) {
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Icon(
                                            Icons.Default.History,
                                            contentDescription = stringResource(R.string.version_history),
                                            tint = VibePurple,
                                            modifier = Modifier.size(14.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            },
            navigationIcon = {
                IconButton(onClick = onClose) {
                    Icon(
                        Icons.Default.Close,
                        contentDescription = stringResource(R.string.close),
                        tint = TextPrimary
                    )
                }
            },
            actions = {
                if (visualEdit) {
                    IconButton(onClick = { picking = !picking; if (picking) picked = null }, enabled = !isTweaking) {
                        Icon(
                            Icons.Default.TouchApp,
                            contentDescription = stringResource(if (picking) R.string.visual_edit_tap_element else R.string.visual_edit_select),
                            tint = if (picking) VibePurple else TextPrimary
                        )
                    }
                }
                IconButton(onClick = { reloadTrigger++ }) {
                    Icon(
                        Icons.Default.Refresh,
                        contentDescription = stringResource(R.string.reload),
                        tint = TextPrimary
                    )
                }

                if (isSaved) {
                    IconButton(onClick = {}, enabled = false) {
                        Icon(
                            Icons.Default.Check,
                            contentDescription = stringResource(R.string.saved),
                            tint = SuccessGreen
                        )
                    }
                } else {
                    IconButton(
                        onClick = onSave,
                        enabled = !isSaving
                    ) {
                        if (isSaving) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                color = VibePurple,
                                strokeWidth = 2.dp
                            )
                        } else {
                            Icon(
                                Icons.Default.Save,
                                contentDescription = stringResource(R.string.save),
                                tint = VibePurple
                            )
                        }
                    }
                }

                // Publish button
                IconButton(
                    onClick = onPublish,
                    enabled = !isDeploying && deployedUrl == null
                ) {
                    if (isDeploying) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(20.dp),
                            color = VibeGreen,
                            strokeWidth = 2.dp
                        )
                    } else {
                        Icon(
                            Icons.Default.Publish,
                            contentDescription = stringResource(R.string.publish),
                            tint = if (deployedUrl != null) SuccessGreen else VibeGreen
                        )
                    }
                }

                if (reportProjectId != null) {
                    Box {
                        IconButton(onClick = { menuOpen = true }, modifier = Modifier.testTag(PREVIEW_MENU_TAG)) {
                            Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.more_options), tint = TextPrimary)
                        }
                        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, containerColor = DarkSurfaceVariant) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.report_content), color = TextPrimary) },
                                leadingIcon = { Icon(Icons.Outlined.Flag, contentDescription = null, tint = TextSecondary) },
                                onClick = { menuOpen = false; showReport = true }
                            )
                        }
                    }
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(
                containerColor = DarkSurface,
                titleContentColor = TextPrimary
            ),
            expandedHeight = 52.dp // slim: the preview is what matters on this screen
        )

        // Deployed URL banner
        if (deployedUrl != null) {
            Surface(
                color = VibeGreen.copy(alpha = 0.15f),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.live),
                            color = VibeGreen,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = deployedUrl,
                            color = TextPrimary,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    Row {
                        IconButton(
                            onClick = {
                                clipboardManager.setText(AnnotatedString(com.kreativekoala.vibecoder.ui.apps.share.ShareLinks.tagged(deployedUrl, com.kreativekoala.vibecoder.ui.apps.share.ShareLinks.SRC_COPY)))
                                CopyFeedback.show(context)
                            },
                            modifier = Modifier.size(32.dp)
                        ) {
                            Icon(Icons.Default.ContentCopy, stringResource(R.string.copy), tint = TextSecondary, modifier = Modifier.size(18.dp))
                        }
                        IconButton(
                            onClick = {
                                com.kreativekoala.vibecoder.util.TapFeedback.openUrl(context, openUrl ?: deployedUrl, "preview_banner_open")
                            },
                            modifier = Modifier.size(32.dp)
                        ) {
                            Icon(Icons.Default.OpenInBrowser, stringResource(R.string.open), tint = TextSecondary, modifier = Modifier.size(18.dp))
                        }
                        val shareText = stringResource(R.string.preview_share_text, com.kreativekoala.vibecoder.ui.apps.share.ShareLinks.tagged(deployedUrl, com.kreativekoala.vibecoder.ui.apps.share.ShareLinks.SRC_SHARE))
                        val shareLabel = stringResource(R.string.share)
                        IconButton(
                            onClick = {
                                if (com.kreativekoala.vibecoder.util.TapFeedback.shareText(context, shareText, shareLabel, "preview_banner_share")) FirebaseAnalyticsHelper.logProjectShared()
                            },
                            modifier = Modifier.size(32.dp)
                        ) {
                            Icon(Icons.Default.Share, stringResource(R.string.share), tint = TextSecondary, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }

        // Feedback row
        Surface(
            color = DarkSurface,
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(if (feedbackSent != null) R.string.live_preview_feedback_thanks else R.string.live_preview_feedback_ask),
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary,
                    modifier = Modifier.weight(1f)
                )
                IconButton(
                    onClick = { onFeedback("up") },
                    enabled = feedbackSent == null,
                    modifier = Modifier.size(36.dp)
                ) {
                    Icon(
                        if (feedbackSent == "up") Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp,
                        contentDescription = stringResource(R.string.cd_thumbs_up),
                        tint = if (feedbackSent == "up") SuccessGreen else TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                }
                IconButton(
                    onClick = {
                        onFeedback("down")
                        // Give the next step: open the change box with the keyboard, unless a change is already running.
                        if (!isTweaking) {
                            if (showTweakBar) tweakFocusRequester.requestFocus() else showTweakBar = true
                        }
                    },
                    enabled = feedbackSent == null,
                    modifier = Modifier.size(36.dp)
                ) {
                    Icon(
                        if (feedbackSent == "down") Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown,
                        contentDescription = stringResource(R.string.cd_thumbs_down),
                        tint = if (feedbackSent == "down") ErrorRed else TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }

        // WebView — use URL if available, fall back to local file
        if (previewUrl != null) {
            UrlWebViewComposable(
                url = previewUrl,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .testTag(PREVIEW_WEB_TAG),
                reloadTrigger = reloadTrigger,
                onRuntimeError = onRuntimeError,
                picking = picking,
                onPick = onPick,
                onLoadOutcome = onLoadOutcome
            )
        } else if (bundleDir != null) {
            WebViewComposable(
                bundleDir = bundleDir,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .testTag(PREVIEW_WEB_TAG),
                reloadTrigger = reloadTrigger,
                onRuntimeError = onRuntimeError,
                picking = picking,
                onPick = onPick,
                onLoadOutcome = onLoadOutcome
            )
        }

        if (picking) {
            Text(stringResource(R.string.visual_edit_tap_element), color = VibePurple, style = MaterialTheme.typography.labelMedium,
                modifier = Modifier.fillMaxWidth().background(DarkSurface).padding(horizontal = 16.dp, vertical = 6.dp))
        }

        if (onFixErrors != null && runtimeErrors.isNotEmpty() && !errorsPutAway && !isTweaking) {
            val errors = runtimeErrors
            val request = stringResource(R.string.preview_error_request, PreviewErrors.short(errors.first()))
            LaunchedEffect(Unit) { NextStepEvents.previewErrorShown(previewUrl ?: bundleDir?.absolutePath.orEmpty()) }
            PreviewErrorCard(
                errors = errors,
                enabled = !isTweaking,
                onFix = {
                    errorsPutAway = true
                    showTweakBar = true
                    onFixErrors(request, errors)
                },
                onDismiss = { errorsPutAway = true },
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
            )
        }

        tweakOutcome?.let {
            TweakOutcomeCard(
                it, onTweakOutcomeDismissed, Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                onNextStep = { text -> onTweak(text, com.kreativekoala.vibecoder.ui.nextstep.NextStep.VIA_CHIP) },
                chipsEnabled = !isTweaking,
                compact = true
            )
        }

        // Bottom area: the change box, or (closed) a slim bar that opens it. The column above takes the keyboard off the screen,
        // so both sit right above it and the preview gets what is left.
        if (!showTweakBar && !isTweaking) {
            CollapsedChangeBar(onOpen = { showTweakBar = true }, onVoice = { launchSpeech() })
        } else {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .animateContentSize()
            ) {
                Surface(
                    color = DarkSurface,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column {
                        picked?.let { el ->
                            VisualEditPanel(el, enabled = !isTweaking, onSend = { words -> picked = null; onTweak(words, VisualEdit.VIA) }, onClear = { picked = null },
                                quickEdit = quickEdit?.let { send ->
                                    val reloading: suspend (com.kreativekoala.vibecoder.data.model.QuickEditRequest) -> QuickEditResult =
                                        { req -> send(req).also { r -> if (r is QuickEditResult.Saved && !r.unchanged) reloadTrigger++ } }
                                    reloading
                                })
                        }
                        if (tweakPicture) TweakPictureRow(pictureProblem, onDismissProblem = { pictureProblem = null })
                        // Phase text during tweak
                        if (isTweaking && tweakPhase.isNotEmpty()) {
                            Text(
                                text = tweakPhase,
                                style = MaterialTheme.typography.labelSmall,
                                color = VibePurple,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
                            )
                        }

                        if (tweakCut || PromptLimit.nearLimit(tweakText.length)) PromptCounter(tweakText.length, tweakCut)

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.Bottom // the buttons stay by the last line as the box grows
                        ) {
                            OutlinedTextField(
                                value = tweakText,
                                onValueChange = {
                                    val limited = PromptLimit.apply(tweakText, it)
                                    tweakCut = limited.cut
                                    tweakText = limited.text
                                    if (limited.text.isBlank() && draftTweak != null) onDraftDropped()
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .focusRequester(tweakFocusRequester),
                                placeholder = {
                                    Text(
                                        stringResource(if (feedbackSent == "down" && tweakText.isEmpty()) R.string.live_preview_change_hint_after_down else R.string.live_preview_change_hint),
                                        color = TextTertiary
                                    )
                                },
                                enabled = !isTweaking,
                                // a change is a sentence or two: it wraps (up to 4 lines, so the preview keeps its room), Enter adds a line
                                singleLine = false,
                                maxLines = 4,
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Default),
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedBorderColor = VibePurple,
                                    unfocusedBorderColor = DarkBorder,
                                    focusedContainerColor = DarkSurfaceVariant,
                                    unfocusedContainerColor = DarkSurfaceVariant,
                                    cursorColor = VibePurple,
                                    focusedTextColor = TextPrimary,
                                    unfocusedTextColor = TextPrimary
                                ),
                                shape = RoundedCornerShape(24.dp)
                            )

                            Spacer(modifier = Modifier.width(4.dp))

                            if (isTweaking) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(40.dp),
                                    color = VibePurple,
                                    strokeWidth = 3.dp
                                )
                            } else {
                                if (tweakPicture) TweakPictureButton(enabled = true, onClick = pickPicture)
                                // Mic button
                                IconButton(
                                    onClick = { launchSpeech() },
                                    modifier = Modifier.size(40.dp)
                                ) {
                                    Icon(
                                        Icons.Default.Mic,
                                        contentDescription = stringResource(R.string.create_cd_voice_input),
                                        tint = TextSecondary
                                    )
                                }

                                // Send button
                                IconButton(
                                    onClick = {
                                        val el = picked
                                        if (el != null) { picked = null; onTweak(VisualEdit.scopedChange(tweakText, el), VisualEdit.VIA) }
                                        else onTweak(tweakText, if (initialTweak != null && tweakText == initialTweak) "suggestion" else null)
                                        tweakText = ""
                                        tweakCut = false
                                    },
                                    enabled = tweakText.isNotBlank(),
                                    modifier = Modifier.size(40.dp)
                                ) {
                                    Icon(
                                        Icons.Default.Send,
                                        contentDescription = stringResource(R.string.build_chat_send_tweak),
                                        tint = if (tweakText.isNotBlank()) VibePurple else TextTertiary
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * The change box while it is closed: one slim row under the preview, so it never covers the app the way a floating button
 * would (generated apps often have their own buttons or tabs in the bottom corner). Tap it to type, or the mic to speak.
 */
@Composable
private fun CollapsedChangeBar(onOpen: () -> Unit, onVoice: () -> Unit) {
    Surface(color = DarkSurface, modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            val improve = stringResource(R.string.cd_improve_app)
            Row(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(20.dp))
                    .background(DarkSurfaceVariant)
                    .clickable(onClickLabel = improve, onClick = onOpen)
                    .semantics(mergeDescendants = true) { contentDescription = improve }
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Default.Edit, contentDescription = null, tint = VibePurple, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.live_preview_change_hint),
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(modifier = Modifier.width(4.dp))
            IconButton(onClick = onVoice, modifier = Modifier.size(40.dp)) {
                Icon(Icons.Default.Mic, contentDescription = stringResource(R.string.create_cd_voice_input), tint = TextSecondary)
            }
        }
    }
}

/** Whether the pick outlives the next page load (quick edit's own reload), and the key the pick is remembered under. */
private class PickHold {
    var hold = false
    var key: Any = Any()
}
