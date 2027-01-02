package com.kreativekoala.vibecoder.navigation

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.ui.paywall.GenerationLimit
import com.kreativekoala.vibecoder.util.Monetization
import com.kreativekoala.vibecoder.ui.account.SubscriptionPlansScreen
import com.kreativekoala.vibecoder.ui.apps.ProjectDetailScreen
import com.kreativekoala.vibecoder.ui.auth.AuthViewModel
import com.kreativekoala.vibecoder.ui.auth.SignInScreen
import com.kreativekoala.vibecoder.ui.browse.BrowseScreen
import com.kreativekoala.vibecoder.ui.browse.ProjectPreviewScreen
import com.kreativekoala.vibecoder.ui.create.PushViewModel
import com.kreativekoala.vibecoder.util.PushOpen
import com.kreativekoala.vibecoder.ui.landing.LandingScreen
import com.kreativekoala.vibecoder.ui.main.MainScreen
import com.kreativekoala.vibecoder.ui.onboarding.OnboardingScreen
import com.kreativekoala.vibecoder.ui.theme.DarkBackground

private const val PREFS_NAME = "vibebuild_prefs"
private const val KEY_ONBOARDING_COMPLETED = "onboarding_completed"

private val beforeTheApp = setOf(
    Screen.Landing.route, Screen.SignIn.route, Screen.Onboarding.route, Screen.Paywall.route, Screen.HardPaywall.route
)

/**
 * What to do about a session our server refused (SessionExpiry): nothing yet (no refusal, or no screen yet), drop it (the person
 * is already on sign-in or the first-run screens, where a 401 is expected), or take the person to sign-in on top of where they are.
 */
internal object SessionRoute {
    enum class Action { NONE, DROP, SIGN_IN }

    fun action(pending: Boolean, currentRoute: String?): Action = when {
        !pending || currentRoute == null -> Action.NONE
        currentRoute in beforeTheApp -> Action.DROP
        else -> Action.SIGN_IN
    }
}

@Composable
fun VibeBuildNavGraph() {
    val navController = rememberNavController()
    val authViewModel: AuthViewModel = hiltViewModel()
    val isAuthenticated by authViewModel.isAuthenticated.collectAsState()
    val isAuthResolved by authViewModel.isAuthResolved.collectAsState()
    val context = LocalContext.current

    // Wait for the Supabase session to be checked before deciding the start destination.
    // Without this guard the NavHost would always start at Landing because the session
    // hasn't been restored yet on cold start.
    if (!isAuthResolved) {
        // Show an empty dark screen while auth state is being resolved (typically <200ms)
        Box(modifier = Modifier.fillMaxSize().background(DarkBackground))
        return
    }

    val startDestination = remember(isAuthenticated) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hasCompletedOnboarding = prefs.getBoolean(KEY_ONBOARDING_COMPLETED, false)
        when {
            !isAuthenticated -> Screen.Landing.route
            !hasCompletedOnboarding -> Screen.Onboarding.route
            else -> Screen.Main.route
        }
    }

    // A tapped notification opens the app it is about, once the person is signed in and past the first-run screens.
    val pushViewModel: PushViewModel = hiltViewModel()
    val pushTap by PushOpen.pending.collectAsState()
    val currentRoute = navController.currentBackStackEntryAsState().value?.destination?.route
    LaunchedEffect(pushTap, currentRoute, isAuthenticated) {
        if (pushTap == null || !isAuthenticated || currentRoute == null || currentRoute in beforeTheApp) return@LaunchedEffect
        val tap = PushOpen.take() ?: return@LaunchedEffect
        if (tap.kind == com.kreativekoala.vibecoder.data.repository.NextStepPush.KIND) {
            // An idea notice: its tap is recorded with its own token when the app's screen asks for the ideas.
            if (tap.projectId != null && tap.token != null) com.kreativekoala.vibecoder.ui.nextstep.NextStepLink.offer(com.kreativekoala.vibecoder.ui.nextstep.NextStepLinkTap(tap.projectId, tap.token))
        } else {
            pushViewModel.onOpened(tap.kind)
            // An Autopilot notice: the app's screen brings its Autopilot card into view.
            if (tap.autopilot && tap.projectId != null) com.kreativekoala.vibecoder.ui.apps.autopilot.AutopilotLink.offer(tap.projectId)
        }
        tap.projectId?.let { id ->
            navController.navigate(Screen.ProjectDetail.createRoute(id)) { launchSingleTop = true }
        }
    }

    // Install lifecycle (no-ops while the feature is off): the screen the person was last on, the one-time notice and the one
    // optional question, which appear only once they are past sign-in and the first-run screens.
    LaunchedEffect(currentRoute) {
        // The main route is skipped: its tabs report themselves (create, apps, browse, account).
        if (currentRoute != null && currentRoute != Screen.Main.route) com.kreativekoala.vibecoder.lifecycle.LifecycleReporter.onScreen(currentRoute)
    }
    // A dead session (the server answered 401): sign-in opens on top of the current screen, so nothing typed or open is lost, and
    // a new sign-in goes back to it. The saved session is kept until the new one replaces it.
    var reauthenticating by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
    val sessionRefused by com.kreativekoala.vibecoder.data.remote.SessionExpiry.pending.collectAsState()
    LaunchedEffect(sessionRefused, currentRoute) {
        when (SessionRoute.action(sessionRefused, currentRoute)) {
            SessionRoute.Action.NONE -> Unit
            SessionRoute.Action.DROP -> com.kreativekoala.vibecoder.data.remote.SessionExpiry.consume()
            SessionRoute.Action.SIGN_IN -> {
                com.kreativekoala.vibecoder.data.remote.SessionExpiry.consume()
                reauthenticating = true
                navController.navigate(Screen.SignIn.route) { launchSingleTop = true }
            }
        }
    }
    // Leaving sign-in any other way (Back) ends the re-sign-in, so a later ordinary sign-in takes its usual path.
    LaunchedEffect(currentRoute) {
        if (currentRoute != null && currentRoute != Screen.SignIn.route) reauthenticating = false
    }

    val inApp = isAuthenticated && currentRoute != null && currentRoute !in beforeTheApp
    com.kreativekoala.vibecoder.ui.lifecycle.LifecycleDialogs(inApp = inApp)
    com.kreativekoala.vibecoder.ui.lifecycle.LifecycleNotice(inApp = inApp)

    Box(modifier = Modifier.fillMaxSize()) {
    NavHost(
        navController = navController,
        startDestination = startDestination
    ) {
        composable(Screen.Landing.route) {
            // An idea typed on the landing screen is kept on the phone (PendingIdea) and built right after sign-in.
            val leaveLanding: (String, Boolean) -> Unit = { idea, getStarted ->
                val ideas = com.kreativekoala.vibecoder.ui.landing.PendingIdea.of(context)
                ideas.save(idea, System.currentTimeMillis())
                if (getStarted) {
                    com.kreativekoala.vibecoder.analytics.ActivationSteps.step(
                        if (idea.isNotBlank()) com.kreativekoala.vibecoder.analytics.ActivationSteps.CTA_WITH_IDEA
                        else com.kreativekoala.vibecoder.analytics.ActivationSteps.CTA_PLAIN
                    )
                }
                navController.navigate(Screen.SignIn.route)
            }
            LandingScreen(
                onGetStarted = { idea -> leaveLanding(idea, true) },
                onSignIn = { idea -> leaveLanding(idea, false) }
            )
        }

        composable(Screen.SignIn.route) {
            SignInScreen(
                reauthenticate = reauthenticating,
                onSignInSuccess = {
                    if (reauthenticating) {
                        reauthenticating = false
                        com.kreativekoala.vibecoder.data.remote.SessionExpiry.signedIn()
                        // back to the screen the person was on; if nothing is under sign-in, fall through to the usual route
                        if (navController.previousBackStackEntry != null && navController.popBackStack()) return@SignInScreen
                    }
                    com.kreativekoala.vibecoder.analytics.ActivationSteps.step(com.kreativekoala.vibecoder.analytics.ActivationSteps.SIGNED_IN)
                    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    // Someone who already described an app goes straight to its build: the intro pages are skipped (Create starts it).
                    val ideaWaiting = com.kreativekoala.vibecoder.ui.landing.PendingIdea.of(context).has(System.currentTimeMillis())
                    if (ideaWaiting && !prefs.getBoolean(KEY_ONBOARDING_COMPLETED, false)) {
                        prefs.edit().putBoolean(KEY_ONBOARDING_COMPLETED, true).apply()
                        com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper.logOnboardingSkipped(0)
                    }
                    val hasCompletedOnboarding = prefs.getBoolean(KEY_ONBOARDING_COMPLETED, false)
                    if (hasCompletedOnboarding) {
                        navController.navigate(Screen.Main.route) {
                            popUpTo(Screen.Landing.route) { inclusive = true }
                        }
                    } else {
                        navController.navigate(Screen.Onboarding.route) {
                            popUpTo(Screen.Landing.route) { inclusive = true }
                        }
                    }
                }
            )
        }

        composable(Screen.Onboarding.route) {
            OnboardingScreen(
                onComplete = {
                    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    prefs.edit().putBoolean(KEY_ONBOARDING_COMPLETED, true).apply()
                    // people who already subscribe (for example after a reinstall) go straight in
                    val next = if (GenerationLimit.showsPostOnboardingPaywall(MainActivity.isPremiumUser(context))) Screen.Paywall.route else Screen.Main.route
                    // Clear the whole back stack so nothing earlier (a second onboarding entry, sign-in, landing) is behind it.
                    navController.navigate(next) {
                        popUpTo(0) { inclusive = true }
                    }
                }
            )
        }

        composable(Screen.Paywall.route) {
            SubscriptionPlansScreen(
                // Closing the post-onboarding paywall always lands on the main screen, whatever is behind it.
                onBack = {
                    navController.navigate(Screen.Main.route) {
                        popUpTo(0) { inclusive = true }
                    }
                }
            )
        }

        composable(Screen.Main.route) {
            MainScreen(
                onSignOut = {
                    navController.navigate(Screen.SignIn.route) {
                        popUpTo(0) { inclusive = true }
                    }
                },
                onNavigateToSubscriptions = {
                    if (!Monetization.ALL_FREE) navController.navigate(Screen.SubscriptionPlans.route)
                },
                onNavigateToHardPaywall = {
                    if (!Monetization.ALL_FREE) navController.navigate(Screen.HardPaywall.route)
                },
                onNavigateToProjectDetail = { projectId ->
                    navController.navigate(Screen.ProjectDetail.createRoute(projectId))
                },
                onNavigateToProjectPreview = { projectId ->
                    navController.navigate(Screen.ProjectPreview.createRoute(projectId))
                }
            )
        }

        composable(
            route = Screen.ProjectDetail.route,
            arguments = listOf(navArgument("projectId") { type = NavType.StringType })
        ) { backStackEntry ->
            val projectId = backStackEntry.arguments?.getString("projectId") ?: return@composable
            ProjectDetailScreen(
                projectId = projectId,
                onBack = { navController.popBackStack() },
                onUpgrade = { if (!Monetization.ALL_FREE) navController.navigate(Screen.SubscriptionPlans.route) },
                // The Autopilot card asks for Pro only while the server's Autopilot Pro gate is on, so this opens the RevenueCat paywall
                // even though the rest of the app is free (ALL_FREE). The plans screen pops back to the project after a purchase.
                onAutopilotPro = { navController.navigate(Screen.SubscriptionPlans.route) }
            )
        }

        composable(Screen.Browse.route) {
            // Feature events: Browse opened once per visit (saved, so coming back from a preview does not count again).
            var browseReported by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
            androidx.compose.runtime.LaunchedEffect(Unit) {
                if (!browseReported) { browseReported = true; com.kreativekoala.vibecoder.analytics.ScreenEvents.send(com.kreativekoala.vibecoder.analytics.ScreenEvents.BROWSE) }
            }
            BrowseScreen(
                onProjectClick = { projectId ->
                    com.kreativekoala.vibecoder.analytics.ScreenEvents.send(com.kreativekoala.vibecoder.analytics.ScreenEvents.BROWSE_APP)
                    navController.navigate(Screen.ProjectPreview.createRoute(projectId))
                },
                onBack = { navController.popBackStack() }
            )
        }

        composable(
            route = Screen.ProjectPreview.route,
            arguments = listOf(navArgument("projectId") { type = NavType.StringType })
        ) { backStackEntry ->
            val projectId = backStackEntry.arguments?.getString("projectId") ?: return@composable
            ProjectPreviewScreen(
                projectId = projectId,
                onBack = { navController.popBackStack() }
            )
        }

        composable(Screen.SubscriptionPlans.route) {
            SubscriptionPlansScreen(
                onBack = { navController.popBackStack() }
            )
        }

        composable(Screen.HardPaywall.route) {
            SubscriptionPlansScreen(
                onBack = { navController.popBackStack() },
                hardGate = true,
            )
        }
    }
    // A change sent to an app deleted elsewhere closes that app's screen (it may have been opened from Create or Apps): the reason
    // is shown here, over whichever screen comes back, once. Lifted above the tab bar on the main screen.
    GoneAppSnackbar(
        aboveTabBar = currentRoute == Screen.Main.route,
        modifier = Modifier.align(androidx.compose.ui.Alignment.BottomCenter)
    )
    }
}

/** Height of MainScreen's Material 3 NavigationBar above the system navigation bar. */
internal val TAB_BAR_HEIGHT = 80.dp

internal const val GONE_APP_SNACKBAR_TAG = "gone_app_snackbar"

/**
 * Shows R.string.app_deleted_change_not_made once per [com.kreativekoala.vibecoder.data.local.GoneProjects.notice].
 *
 * Two things build 121 got wrong (S22 check 2026-12-30, the snackbar never appeared):
 * - It was a LaunchedEffect keyed on the notice that cleared the notice before showing. Clearing it changed the key, which cancelled
 *   the effect mid-showSnackbar, so the snackbar was dismissed in the same frame. The notice is now collected by one long-lived
 *   effect, so clearing it never cancels the snackbar being shown.
 * - It sat at the very bottom of an edge-to-edge window, under the 3-button navigation bar and the tab bar. It now keeps clear of
 *   the system navigation bar and the keyboard, and of the tab bar when [aboveTabBar].
 */
@Composable
internal fun GoneAppSnackbar(aboveTabBar: Boolean, modifier: Modifier = Modifier) {
    val host = remember { androidx.compose.material3.SnackbarHostState() }
    val message by androidx.compose.runtime.rememberUpdatedState(
        androidx.compose.ui.res.stringResource(com.kreativekoala.vibecoder.R.string.app_deleted_change_not_made)
    )
    LaunchedEffect(Unit) {
        com.kreativekoala.vibecoder.data.local.GoneProjects.notice.collect { pending ->
            if (pending) {
                com.kreativekoala.vibecoder.data.local.GoneProjects.noticeShown()
                host.showSnackbar(message)
            }
        }
    }
    androidx.compose.material3.SnackbarHost(
        host,
        modifier = modifier
            .testTag(GONE_APP_SNACKBAR_TAG)
            .navigationBarsPadding()
            .imePadding()
            .padding(bottom = if (aboveTabBar) TAB_BAR_HEIGHT else 0.dp)
    )
}
