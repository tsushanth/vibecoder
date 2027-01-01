package com.kreativekoala.vibecoder.navigation

import android.app.Application
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/*
 * Same pattern as ScribeAI crash h-9bdb8a51c1 (ai-notetaker PR #405): "IndexOutOfBoundsException: Index -1 out of bounds for
 * length 1" at androidx.navigation.compose.NavHost (NavHost.kt:620 in navigation-compose 2.8.x), Android 14+.
 *
 * targetSdk 36 turns predictive back on. In 2.8.x, if the app's own navigation leaves a single screen on the back stack
 * while a back swipe is in progress (for example a popUpTo(0) navigate, or a pop to the start screen), the NavHost's cancel
 * path only resets its "in predictive back" flag when more than one screen is left. The flag stays on, the next swipe
 * progress reads currentBackStack[size - 2] = [-1] and the app crashes (or the screen freezes on the old transition).
 * navigation-compose 2.9.x resets the flag in a finally block and guards the read.
 *
 * This test drives that exact sequence through the activity's real OnBackPressedDispatcher.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class NavHostBackGestureTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun swipe(x: Float, progress: Float) = BackEventCompat(x, 100f, progress, BackEventCompat.EDGE_LEFT)

    @Test
    fun backStackClearedDuringBackSwipeDoesNotCrash() {
        lateinit var nav: NavHostController
        compose.setContent {
            nav = rememberNavController()
            NavHost(navController = nav, startDestination = "home") {
                composable("home") { Text("Home") }
                composable("note") { Text("Note") }
                composable("login") { Text("Login") }
            }
        }
        compose.runOnIdle { nav.navigate("note") }
        compose.waitForIdle()

        val dispatcher = compose.activity.onBackPressedDispatcher
        compose.runOnIdle {
            dispatcher.dispatchOnBackStarted(swipe(0f, 0f))
            dispatcher.dispatchOnBackProgressed(swipe(20f, 0.1f))
        }
        compose.waitForIdle()

        // Mid-swipe, the app clears the back stack (popUpTo(0)).
        compose.runOnIdle { nav.navigate("login") { popUpTo(0) { inclusive = true } } }
        compose.waitForIdle()

        // The swipe keeps moving, then the person lets go. 2.8.5 crashed here.
        compose.runOnIdle { dispatcher.dispatchOnBackProgressed(swipe(60f, 0.3f)) }
        compose.waitForIdle()
        compose.runOnIdle { dispatcher.dispatchOnBackCancelled() }
        compose.waitForIdle()

        compose.onNodeWithText("Login").assertExists()
    }

    /** Swipe progress and the back stack clearing land in the same frame: the user's IndexOutOfBoundsException. */
    @Test
    fun swipeProgressAndBackStackClearInOneFrameDoNotCrash() {
        lateinit var nav: NavHostController
        compose.setContent {
            nav = rememberNavController()
            NavHost(navController = nav, startDestination = "home") {
                composable("home") { Text("Home") }
                composable("note") { Text("Note") }
                composable("login") { Text("Login") }
            }
        }
        compose.runOnIdle { nav.navigate("note") }
        compose.waitForIdle()

        val dispatcher = compose.activity.onBackPressedDispatcher
        compose.runOnIdle {
            dispatcher.dispatchOnBackStarted(swipe(0f, 0f))
            dispatcher.dispatchOnBackProgressed(swipe(20f, 0.1f))
        }
        compose.waitForIdle()

        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { dispatcher.dispatchOnBackProgressed(swipe(60f, 0.3f)) }
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        compose.runOnUiThread { nav.navigate("login") { popUpTo(0) { inclusive = true } } }
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.autoAdvance = true
        compose.runOnIdle { dispatcher.dispatchOnBackCancelled() }
        compose.waitForIdle()

        compose.onNodeWithText("Login").assertExists()
    }

    @Test
    fun goHomeDuringBackSwipeDoesNotCrash() {
        lateinit var nav: NavHostController
        compose.setContent {
            nav = rememberNavController()
            NavHost(navController = nav, startDestination = "home") {
                composable("home") { Text("Home") }
                composable("note") { Text("Note") }
            }
        }
        compose.runOnIdle { nav.navigate("note") }
        compose.waitForIdle()

        val dispatcher = compose.activity.onBackPressedDispatcher
        compose.runOnIdle {
            dispatcher.dispatchOnBackStarted(swipe(0f, 0f))
            dispatcher.dispatchOnBackProgressed(swipe(20f, 0.1f))
        }
        compose.waitForIdle()

        // The app pops back to the start screen while the swipe is still running.
        compose.runOnIdle { nav.popBackStack("home", inclusive = false) }
        compose.waitForIdle()

        compose.runOnIdle { dispatcher.dispatchOnBackProgressed(swipe(60f, 0.3f)) }
        compose.waitForIdle()
        compose.runOnIdle { dispatcher.dispatchOnBackCancelled() }
        compose.waitForIdle()

        compose.onNodeWithText("Home").assertExists()
    }
}
