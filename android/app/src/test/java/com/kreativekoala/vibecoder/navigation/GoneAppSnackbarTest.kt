package com.kreativekoala.vibecoder.navigation

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.local.GoneProjects
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The deleted-app snackbar (#753) never appeared on the S22 in build 121. Laid out for real on the JVM (Robolectric, a 411 x 891 dp
 * phone, edge to edge, a 48 dp 3-button navigation bar): the snackbar must still be on screen a second after the app's screen closed,
 * and its text must sit above the navigation bar (and above the tab bar on the main screen).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class GoneAppSnackbarTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val screenH = 891f
    private val navBarPx = 144 // 48 dp at xxhdpi
    private val navBarDp = 48f
    private val message get() = rule.activity.getString(R.string.app_deleted_change_not_made)

    @Before fun setUp() = GoneProjects.clear()
    @After fun tearDown() = GoneProjects.clear()

    private var screenOpen by mutableStateOf(true)

    private fun show(aboveTabBar: Boolean) {
        rule.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(rule.activity.window, false) }
        rule.setContent {
            Box(Modifier.fillMaxSize()) {
                // stands in for the NavHost: the app's screen, then the screen that comes back after it closes
                if (screenOpen) Text("Preview & Tweak") else Text("My Apps")
                GoneAppSnackbar(aboveTabBar = aboveTabBar, modifier = Modifier.align(Alignment.BottomCenter))
            }
        }
        rule.runOnUiThread {
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 72, 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, navBarPx))
                .build()
            ViewCompat.dispatchApplyWindowInsets(rule.activity.window.decorView, insets)
        }
        rule.waitForIdle()
    }

    /** A change answered 404: the notice is left and the app's screen closes, as ProjectDetailViewModel and CreateViewModel do. */
    private fun changeToADeletedApp() {
        rule.runOnUiThread {
            GoneProjects.markDeletedDuringChange("p1")
            screenOpen = false
        }
    }

    @Test fun theMessageStaysOnScreenAfterTheScreenClosesAndIsShownOnce() {
        show(aboveTabBar = true)
        rule.mainClock.autoAdvance = false
        changeToADeletedApp()
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithText("My Apps").assertIsDisplayed()
        rule.onNodeWithText(message).assertIsDisplayed()
        assertEquals("the notice is used up, so it is shown once", false, GoneProjects.notice.value)
    }

    @Test fun theMessageSitsAboveTheNavigationBar() {
        show(aboveTabBar = false)
        changeToADeletedApp()
        rule.mainClock.advanceTimeBy(500)
        val bottom = rule.onNodeWithText(message).getUnclippedBoundsInRoot().bottom.value
        assertTrue("text bottom $bottom dp is behind the ${navBarDp} dp navigation bar", bottom <= screenH - navBarDp)
    }

    @Test fun onTheMainScreenTheMessageSitsAboveTheTabBar() {
        show(aboveTabBar = true)
        changeToADeletedApp()
        rule.mainClock.advanceTimeBy(500)
        val bottom = rule.onNodeWithText(message).getUnclippedBoundsInRoot().bottom.value
        val limit = screenH - navBarDp - TAB_BAR_HEIGHT.value
        assertTrue("text bottom $bottom dp is behind the tab bar (must be <= $limit)", bottom <= limit)
    }
}
