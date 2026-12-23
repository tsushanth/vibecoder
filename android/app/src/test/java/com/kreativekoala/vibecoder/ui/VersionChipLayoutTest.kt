package com.kreativekoala.vibecoder.ui

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.preview.LivePreviewScreen
import com.kreativekoala.vibecoder.ui.preview.PREVIEW_MENU_TAG
import com.kreativekoala.vibecoder.ui.preview.VERSION_CHIP_TAG
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The version chip in the preview's top bar on a 1080 px phone (Galaxy S22: 411 dp wide), with every action shown (Select, Reload,
 * Save, Publish and the menu with Report). Before 2.8.3 the title took the room first, so the chip wrapped ("v" over "3") and its
 * history icon was pushed out.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class VersionChipLayoutTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private fun show(version: Int) {
        rule.setContent {
            VibeBuildTheme {
                LivePreviewScreen(
                    previewUrl = "https://prev-test.example/",
                    onClose = {}, onSave = {}, onPublish = {}, isSaving = false, isSaved = false, isDeploying = false,
                    deployedUrl = null, showDeployDialog = false, onDeployConfirm = {}, onDeployDismiss = {},
                    versionNumber = version,
                    onVersionHistoryClick = {},
                    onFixErrors = { _, _ -> },
                    reportProjectId = "137636bf-adb2-4327-8201-231ec91b2bd1"
                )
            }
        }
        rule.waitForIdle()
    }

    private fun assertChipOnOneLineWithIcon(label: String) {
        val text = rule.onNodeWithText(label, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val chip = rule.onNodeWithTag(VERSION_CHIP_TAG).getUnclippedBoundsInRoot()
        val historyLabel = rule.activity.getString(R.string.version_history)
        val icon = rule.onNodeWithContentDescription(historyLabel, useUnmergedTree = true)
        icon.assertIsDisplayed()
        val iconBounds = icon.getUnclippedBoundsInRoot()
        val lineHeight = (text.bottom - text.top).value
        println("$label: text ${text.right - text.left} x ${lineHeight}dp, chip ${chip.left}..${chip.right}, icon ${iconBounds.left}..${iconBounds.right}")
        assertTrue("\"$label\" wrapped: $lineHeight dp tall", lineHeight < 24f)
        assertTrue("icon outside the chip", iconBounds.left >= chip.left && iconBounds.right <= chip.right)
        assertTrue("icon squeezed to ${iconBounds.right - iconBounds.left}", (iconBounds.right - iconBounds.left).value >= 13f)
        assertTrue("chip runs into the menu", chip.right <= rule.onNodeWithTag(PREVIEW_MENU_TAG).getUnclippedBoundsInRoot().left)
    }

    @Test fun oneDigitVersionStaysOnOneLineWithItsIcon() {
        show(3)
        assertChipOnOneLineWithIcon("v3")
    }

    @Test fun twoDigitVersionStaysOnOneLineWithItsIcon() {
        show(12)
        assertChipOnOneLineWithIcon("v12")
    }

    /** The S22 under test runs a larger display size and text: 1080 px is 360 dp, text at 1.3x. */
    @Config(qualifiers = "w360dp-h780dp-xxxhdpi", fontScale = 1.3f)
    @Test fun largeTextAndDisplaySizeKeepTheChipWhole() {
        show(12)
        assertChipOnOneLineWithIcon("v12")
    }
}
