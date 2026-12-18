package com.kreativekoala.vibecoder.ui.main

import androidx.lifecycle.compose.currentStateAsState
import com.kreativekoala.vibecoder.R
import androidx.compose.ui.res.stringResource
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Explore
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.AddCircleOutline
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.ui.account.AccountScreen
import com.kreativekoala.vibecoder.ui.apps.AppsScreen
import com.kreativekoala.vibecoder.ui.browse.BrowseScreen
import com.kreativekoala.vibecoder.ui.create.CreateScreen
import com.kreativekoala.vibecoder.ui.nextstep.NextStep
import com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents
import com.kreativekoala.vibecoder.ui.nextstep.NextStepPrefs
import com.kreativekoala.vibecoder.ui.telegram.TelegramBannerPolicy
import com.kreativekoala.vibecoder.ui.telegram.PromoEvents
import com.kreativekoala.vibecoder.ui.telegram.TelegramBot
import com.kreativekoala.vibecoder.ui.theme.DarkBackground
import com.kreativekoala.vibecoder.ui.theme.DarkBorder
import com.kreativekoala.vibecoder.ui.theme.TextSecondary
import com.kreativekoala.vibecoder.ui.theme.VibePurple

data class TabItem(
    val title: String,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector
)

private const val PREF_TELEGRAM_BANNER_DISMISSED = "telegram_banner_dismissed" // legacy one-time flag
private const val PREF_TELEGRAM_BANNER_DISMISSED_AT = "telegram_banner_dismissed_at"

@Composable
fun MainScreen(
    onSignOut: () -> Unit,
    onNavigateToSubscriptions: () -> Unit,
    onNavigateToHardPaywall: () -> Unit,
    onNavigateToProjectDetail: (String) -> Unit,
    onNavigateToProjectPreview: (String) -> Unit,
    viewModel: MainViewModel = hiltViewModel()
) {
    val context = LocalContext.current
    val tabs = listOf(
        TabItem(stringResource(R.string.tab_apps), Icons.Filled.Folder, Icons.Outlined.FolderOpen),
        TabItem(stringResource(R.string.tab_create), Icons.Filled.AddCircle, Icons.Outlined.AddCircleOutline),
        TabItem(stringResource(R.string.tab_browse_nav), Icons.Filled.Explore, Icons.Outlined.Explore),
        TabItem(stringResource(R.string.tab_account), Icons.Filled.AccountCircle, Icons.Outlined.AccountCircle)
    )

    // Saved, so coming back to a recreated screen (after a system picker, say) keeps the tab the person was on.
    var selectedTabIndex by rememberSaveable { mutableIntStateOf(1) }
    // Install lifecycle (no-op while the feature is off): which tab the person is on.
    // Feature events (app_events): a tab opened. Saved, so a recreated screen (rotation, a system picker) does not count it twice.
    var reportedTabIndex by rememberSaveable { mutableIntStateOf(-1) }
    LaunchedEffect(selectedTabIndex) {
        com.kreativekoala.vibecoder.lifecycle.LifecycleReporter.onScreen(listOf("apps", "create", "browse", "account").getOrNull(selectedTabIndex))
        if (reportedTabIndex != selectedTabIndex) {
            reportedTabIndex = selectedTabIndex
            com.kreativekoala.vibecoder.analytics.ScreenEvents.forTab(selectedTabIndex)?.let { com.kreativekoala.vibecoder.analytics.ScreenEvents.send(it) }
        }
    }

    val isSystemDown by viewModel.isSystemDown.collectAsState()
    val rateOffer by com.kreativekoala.vibecoder.util.RatingFallback.offer.collectAsState()
    // "Rate VibeBuild" banner: offered once, 3 days after any review dialog (util/RatingFallback decides; checked on each resume).
    val rateLifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(rateLifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, e ->
            if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME) com.kreativekoala.vibecoder.util.RatingFallback.check(context)
        }
        rateLifecycle.lifecycle.addObserver(observer)
        onDispose { rateLifecycle.lifecycle.removeObserver(observer) }
    }

    // The app preview (Create tab) gets the whole screen: no promo banners, no tab bar. It closes with its own X or Back.
    var previewShown by remember { mutableStateOf(false) }
    val previewFullScreen = MainChrome.previewFullScreen(previewShown, selectedTabIndex)
    val systemMessage by viewModel.systemMessage.collectAsState()

    // Telegram banner: dismissing hides it for TelegramBannerPolicy.RESHOW_AFTER_DAYS days, opening the bot hides it for good
    val prefs = remember { context.getSharedPreferences("app_prefs", android.content.Context.MODE_PRIVATE) }
    var showTelegramBanner by remember {
        val now = System.currentTimeMillis()
        val dismissedAt = TelegramBannerPolicy.effectiveDismissedAt(
            legacyDismissed = prefs.getBoolean(PREF_TELEGRAM_BANNER_DISMISSED, false),
            storedDismissedAt = prefs.getLong(PREF_TELEGRAM_BANNER_DISMISSED_AT, 0L),
            nowMs = now
        )
        if (dismissedAt > 0L && prefs.getLong(PREF_TELEGRAM_BANNER_DISMISSED_AT, 0L) == 0L) {
            prefs.edit().putLong(PREF_TELEGRAM_BANNER_DISMISSED_AT, dismissedAt).apply()
        }
        mutableStateOf(TelegramBannerPolicy.shouldShow(now, dismissedAt, TelegramBot.hasOpened(context)))
    }

    // The one in-app reminder to change the first app (the day after the first build, until it is tapped or closed).
    var reminderProject by remember { mutableStateOf(NextStepPrefs.dueReminderProject(context)) }
    LaunchedEffect(reminderProject) {
        reminderProject?.let { NextStepEvents.tweakShown(null, it, via = NextStep.VIA_REMINDER) }
    }

    // One-time Autopilot credits notice (only once the server reports a balance, i.e. its Pro gate is on).
    val autopilotCredits by viewModel.autopilotCredits.collectAsState()
    var creditsNoticeSeen by remember { mutableStateOf(AutopilotCreditsNotice.seen(context)) }
    val creditsNotice = AutopilotCreditsNotice.content(creditsNoticeSeen, autopilotCredits)
    if (creditsNotice != null && !previewFullScreen) {
        val close = { AutopilotCreditsNotice.markSeen(context); creditsNoticeSeen = true }
        AutopilotCreditsDialog(creditsNotice, onClose = close, onSeeBalance = { close(); selectedTabIndex = 0 })
    }

    // The Create tab has its own Telegram card under the prompt box, so the banner stays off there (one promotion per
    // screen; this also keeps it out of the preview, which only opens on the Create tab).
    val telegramBannerTabOk = MainChrome.telegramBannerTabOk(selectedTabIndex)

    // Home (RatingKit-Android :update): after a finished build, change, publish or export, Play's update dialog may open here
    // (behind the remote flag); otherwise the "Update available / What's new" card, about 1.5 s after the main screen shows.
    // Never over the full-screen preview or the credits notice. Runs again on each return to the screen (ON_RESUME).
    val whatsNewQuiet = !previewFullScreen && creditsNotice == null
    val mainResumed = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle.currentStateAsState().value
        .isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)
    LaunchedEffect(whatsNewQuiet, mainResumed) {
        if (!whatsNewQuiet || !mainResumed) return@LaunchedEffect
        (context as? androidx.activity.ComponentActivity)?.let { com.kreativekoala.update.InAppUpdate.onHomeResumed(it) }
        // Fix notice card, after the other prompts; never in a session where one of them showed (the kit enforces it).
        (context as? android.app.Activity)?.let { com.kreativekoala.notices.Notices.maybeShow(it) }
    }

    // Leaving the main screen, or the preview / credits notice covering it, cancels this visit's pending card / Play prompt.
    androidx.compose.runtime.DisposableEffect(whatsNewQuiet) {
        onDispose { if (whatsNewQuiet) com.kreativekoala.update.InAppUpdate.onHomeLeft() }
    }

    // Usage count: the banner is on screen (not when the maintenance bar replaces it). Once per app launch, see PromoEvents.
    LaunchedEffect(showTelegramBanner, isSystemDown, telegramBannerTabOk, rateOffer) {
        if (showTelegramBanner && !isSystemDown && telegramBannerTabOk && !rateOffer) PromoEvents.impression(PromoEvents.Surface.BANNER)
    }

    Scaffold(
        containerColor = DarkBackground,
        bottomBar = {
            if (!previewFullScreen) Column {
            HorizontalDivider(color = DarkBorder)
            NavigationBar(
                containerColor = DarkBackground,
                contentColor = TextSecondary,
                tonalElevation = 0.dp
            ) {
                tabs.forEachIndexed { index, tab ->
                    NavigationBarItem(
                        selected = selectedTabIndex == index,
                        onClick = { selectedTabIndex = index },
                        icon = {
                            Icon(
                                imageVector = if (selectedTabIndex == index) tab.selectedIcon else tab.unselectedIcon,
                                contentDescription = tab.title
                            )
                        },
                        label = { Text(text = tab.title) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = VibePurple,
                            selectedTextColor = VibePurple,
                            unselectedIconColor = TextSecondary,
                            unselectedTextColor = TextSecondary,
                            indicatorColor = Color.Transparent
                        )
                    )
                }
            }
            }
        }
    ) { innerPadding ->
        // While the preview is full screen, the bars' room is already given by innerPadding: consume it so the preview's own
        // status / navigation / keyboard padding is not added on top (that double padding is what squeezed the preview).
        Column(modifier = Modifier.mainContentInsets(innerPadding, previewFullScreen)) {
            // Maintenance banner (shown when system is down)
            AnimatedVisibility(
                visible = isSystemDown,
                enter = slideInVertically(initialOffsetY = { -it }),
                exit = slideOutVertically(targetOffsetY = { -it })
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xFFB45309))
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = systemMessage ?: stringResource(R.string.main_builds_unavailable),
                        color = Color.White,
                        fontSize = 13.sp,
                        modifier = Modifier.weight(1f)
                    )
                }
            }

            // 3 days after a review dialog: a "Rate VibeBuild" banner opens the Play listing (util/RatingFallback).
            // Same text as the Settings row. Hidden over the full-screen preview and the maintenance bar; the Telegram banner waits.
            AnimatedVisibility(visible = rateOffer && !isSystemDown && !previewFullScreen) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(VibePurple)
                        .clickable { com.kreativekoala.vibecoder.util.RatingFallback.onTap(context) }
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.account_settings_rate),
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f)
                    )
                    IconButton(
                        onClick = { com.kreativekoala.vibecoder.util.RatingFallback.onDismiss() },
                        modifier = Modifier.size(24.dp)
                    ) {
                        Icon(imageVector = Icons.Filled.Close, contentDescription = stringResource(R.string.close), tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }

            // Reminder to change the first app (once; replaces the Telegram banner while it is up)
            AnimatedVisibility(visible = reminderProject != null && !isSystemDown && !previewFullScreen) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(VibePurple)
                        .clickable {
                            val id = reminderProject ?: return@clickable
                            reminderProject = null
                            NextStepPrefs.markReminderDone(context)
                            NextStepEvents.tweakTapped(null, null, via = NextStep.VIA_REMINDER)
                            onNavigateToProjectDetail(id)
                        }
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.main_tweak_reminder_banner),
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f)
                    )
                    IconButton(
                        onClick = {
                            reminderProject = null
                            NextStepPrefs.markReminderDone(context)
                        },
                        modifier = Modifier.size(24.dp)
                    ) {
                        Icon(imageVector = Icons.Filled.Close, contentDescription = stringResource(R.string.close), tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }

            // Telegram banner (dismissible; comes back after a week until the bot has been opened)
            AnimatedVisibility(
                visible = showTelegramBanner && reminderProject == null && !rateOffer && !isSystemDown && telegramBannerTabOk,
                enter = slideInVertically(initialOffsetY = { -it }),
                exit = slideOutVertically(targetOffsetY = { -it })
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xFF1D4ED8))
                        .clickable {
                            showTelegramBanner = false
                            TelegramBot.open(context, TelegramBot.PAYLOAD_BANNER)
                        }
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.main_telegram_banner),
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f)
                    )
                    IconButton(
                        onClick = {
                            showTelegramBanner = false
                            PromoEvents.dismiss(PromoEvents.Surface.BANNER)
                            prefs.edit().putLong(PREF_TELEGRAM_BANNER_DISMISSED_AT, System.currentTimeMillis()).apply()
                        },
                        modifier = Modifier.size(24.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Close,
                            contentDescription = stringResource(R.string.close),
                            tint = Color.White,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }

            // Main content
            Box(modifier = Modifier.weight(1f)) {
                when (selectedTabIndex) {
                    0 -> AppsScreen(
                        modifier = Modifier.fillMaxSize(),
                        onProjectClick = onNavigateToProjectDetail,
                        onCreateClick = { selectedTabIndex = MainChrome.CREATE_TAB }
                    )
                    1 -> CreateScreen(
                        modifier = Modifier.fillMaxSize(),
                        onNavigateToSubscriptions = onNavigateToSubscriptions,
                        onNavigateToHardPaywall = onNavigateToHardPaywall,
                        onPreviewShownChange = { previewShown = it }
                    )
                    2 -> BrowseScreen(
                        modifier = Modifier.fillMaxSize(),
                        onProjectClick = { id ->
                            com.kreativekoala.vibecoder.analytics.ScreenEvents.send(com.kreativekoala.vibecoder.analytics.ScreenEvents.BROWSE_APP)
                            onNavigateToProjectPreview(id)
                        }
                    )
                    3 -> AccountScreen(
                        modifier = Modifier.fillMaxSize(),
                        onSignOut = onSignOut,
                        onSubscriptionsClick = onNavigateToSubscriptions
                    )
                }
            }
        }
    }
}

/** Which of the main screen's bars and banners are on screen (MainScreen). Kept apart so the rules are tested (MainChromeTest). */
object MainChrome {
    const val CREATE_TAB = 1

    /** The app preview opens only on the Create tab; while it is open it gets the whole screen: no tab bar, no banners. */
    fun previewFullScreen(previewShown: Boolean, selectedTab: Int): Boolean = previewShown && selectedTab == CREATE_TAB

    /** The Create tab has its own Telegram card, so the banner stays off there (and so out of the preview). */
    fun telegramBannerTabOk(selectedTab: Int): Boolean = selectedTab != CREATE_TAB
}

/**
 * The tab content's padding. While the preview is full screen, the bars' room is already given by [innerPadding]: it is consumed so
 * the preview's own status / navigation / keyboard padding is not added on top (that double padding squeezed the preview to a sliver
 * with the keyboard up).
 */
fun Modifier.mainContentInsets(innerPadding: PaddingValues, previewFullScreen: Boolean): Modifier =
    padding(innerPadding).then(if (previewFullScreen) Modifier.consumeWindowInsets(innerPadding) else Modifier)
