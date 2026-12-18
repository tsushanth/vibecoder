package com.kreativekoala.vibecoder.ui

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.kreativekoala.vibecoder.ui.main.mainContentInsets
import com.kreativekoala.vibecoder.ui.preview.LivePreviewScreen
import com.kreativekoala.vibecoder.ui.preview.PREVIEW_WEB_TAG
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The full-screen app preview of build 95 (#435), laid out for real on the JVM (Robolectric, a 411 x 891 dp phone): the main
 * screen's Scaffold with the preview inside, exactly as MainScreen composes it ([mainContentInsets], the tab bar left out while the
 * preview is open). The keyboard is a real IME window inset sent to the window, so the preview's own imePadding reacts to it.
 *
 * The old arrangement (tab bar shown, insets not consumed) is laid out too: it must come out clearly worse, so these tests would
 * have caught the sliver the 16 Dec test saw.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class PreviewFullScreenLayoutTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val screenH = 891f
    private val statusBarPx = 72  // 24 dp at xxhdpi
    private val navBarPx = 144    // 48 dp
    private val keyboardPx = 900  // 300 dp

    /** fullScreen = today's MainScreen while the preview is open; false = the arrangement before #435. */
    private fun show(fullScreen: Boolean, changeBoxOpen: Boolean) {
        rule.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(rule.activity.window, false) }
        rule.setContent {
            VibeBuildTheme {
                Scaffold(bottomBar = {
                    if (!fullScreen) Box(Modifier.fillMaxWidth().navigationBarsPadding().height(80.dp)) // the tab bar
                }) { inner ->
                    val content = if (fullScreen) Modifier.mainContentInsets(inner, true) else Modifier.padding(inner)
                    Column(content) {
                        Box(Modifier.weight(1f)) {
                            LivePreviewScreen(
                                previewUrl = "https://prev-test.example/",
                                onClose = {}, onSave = {}, onPublish = {}, isSaving = false, isSaved = false, isDeploying = false,
                                deployedUrl = null, showDeployDialog = false, onDeployConfirm = {}, onDeployDismiss = {},
                                initialTweak = if (changeBoxOpen) "" else null
                            )
                        }
                    }
                }
            }
        }
        rule.waitForIdle()
    }

    private fun sendInsets(keyboard: Boolean) {
        rule.runOnUiThread {
            val b = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, statusBarPx, 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, navBarPx))
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, if (keyboard) keyboardPx else 0))
                .setVisible(WindowInsetsCompat.Type.ime(), keyboard)
            ViewCompat.dispatchApplyWindowInsets(rule.activity.window.decorView, b.build())
        }
        rule.waitForIdle()
    }

    private fun webHeight(): Dp {
        val b = rule.onNodeWithTag(PREVIEW_WEB_TAG, useUnmergedTree = true).getUnclippedBoundsInRoot()
        return b.bottom - b.top
    }

    @Test fun closedTheAppGetsMostOfTheScreen() {
        show(fullScreen = true, changeBoxOpen = false)
        sendInsets(keyboard = false)
        val h = webHeight().value
        println("full screen, change box closed: ${h}dp of ${screenH}dp")
        // 891 dp less status (24) + nav (48) bars, the 52 dp top bar and the slim change bar
        assertTrue("preview only $h dp of $screenH", h >= 0.74f * screenH)
    }

    @Test fun withTheKeyboardUpThePreviewKeepsARealShareNotASliver() {
        show(fullScreen = true, changeBoxOpen = true)
        sendInsets(keyboard = false)
        val before = webHeight().value
        sendInsets(keyboard = true)
        val h = webHeight().value
        println("full screen, change box open: ${before}dp without the keyboard, ${h}dp with it (screen ${screenH}dp)")
        // the keyboard really arrived: it takes 300 dp less the 48 dp navigation bar it covers, only once
        assertTrue("keyboard not applied: $before -> $h", before - h in 240f..260f)
        // and the preview still has well over a third of the screen
        assertTrue("preview only $h dp of $screenH with the keyboard up", h >= 0.40f * screenH)
    }

    @Test fun theOldArrangementWasClearlyWorse() {
        show(fullScreen = false, changeBoxOpen = true)
        sendInsets(keyboard = true)
        val old = webHeight().value
        println("before #435, keyboard up: ${old}dp of ${screenH}dp")
        assertTrue("before #435 the preview was squeezed: $old dp", old < 0.30f * screenH)
    }
}
