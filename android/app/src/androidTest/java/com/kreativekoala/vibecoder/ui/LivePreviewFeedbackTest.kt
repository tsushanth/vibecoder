package com.kreativekoala.vibecoder.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.kreativekoala.vibecoder.ui.preview.LivePreviewScreen
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import org.junit.Rule
import org.junit.Test

/** Thumbs down on the live preview opens the change box with its keyboard; thumbs up does not. */
class LivePreviewFeedbackTest {
    @get:Rule val rule = createComposeRule()

    private fun show() {
        rule.setContent {
            var feedback by remember { mutableStateOf<String?>(null) }
            VibeBuildTheme {
                LivePreviewScreen(
                    onClose = {}, onSave = {}, onPublish = {}, isSaving = false, isSaved = false,
                    isDeploying = false, deployedUrl = null, showDeployDialog = false,
                    onDeployConfirm = {}, onDeployDismiss = {},
                    onFeedback = { feedback = it }, feedbackSent = feedback
                )
            }
        }
    }

    @Test fun thumbsDown_opensAndFocusesChangeBox() {
        show()
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithContentDescription("Thumbs down").performClick()
        rule.waitForIdle()
        rule.onNode(hasSetTextAction()).assertIsDisplayed().assertIsFocused()
        rule.onNodeWithText("What should change?", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun thumbsUp_leavesChangeBoxClosed() {
        show()
        rule.onNodeWithContentDescription("Thumbs up").performClick()
        rule.waitForIdle()
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
    }
}
