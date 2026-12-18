package com.kreativekoala.vibecoder.ui

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.text.TextLayoutResult
import com.kreativekoala.vibecoder.ui.preview.LivePreviewScreen
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** The preview's change box wraps a long request onto several lines, and send still takes all of it. */
class PreviewChangeBoxTest {
    @get:Rule val rule = createComposeRule()

    @Test fun longRequestWrapsAndSendsInFull() {
        val sent = mutableListOf<String>()
        rule.setContent {
            VibeBuildTheme {
                LivePreviewScreen(
                    onClose = {}, onSave = {}, onPublish = {}, isSaving = false, isSaved = false, isDeploying = false,
                    deployedUrl = null, showDeployDialog = false, onDeployConfirm = {}, onDeployDismiss = {},
                    onTweak = { text, _ -> sent += text },
                    initialTweak = "" // opens the change bar with an empty box
                )
            }
        }
        val request = "Make the header purple, add a dark mode switch in the top right corner, and show the total at the bottom of the list"
        val box = rule.onNode(hasSetTextAction())
        box.performTextInput(request)

        val layouts = mutableListOf<TextLayoutResult>()
        box.fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        val lines = layouts.first().lineCount
        assertTrue("expected the request to wrap, got $lines line(s)", lines >= 2)

        rule.onNodeWithContentDescription("Voice input").assertIsDisplayed()
        rule.onNodeWithContentDescription("Send tweak").assertIsDisplayed().assertIsEnabled().performClick()
        assertEquals(listOf(request), sent)
        assertEquals("", box.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
    }

    /** Closed, the change box is a slim bar under the preview (not a button over the app): tapping it opens the box, focused. */
    @Test fun closedBarOpensTheChangeBox() {
        rule.setContent {
            VibeBuildTheme {
                LivePreviewScreen(
                    onClose = {}, onSave = {}, onPublish = {}, isSaving = false, isSaved = false, isDeploying = false,
                    deployedUrl = null, showDeployDialog = false, onDeployConfirm = {}, onDeployDismiss = {}
                )
            }
        }
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithContentDescription("Voice input").assertIsDisplayed()
        rule.onNodeWithContentDescription("Improve this app").assertIsDisplayed().performClick()
        rule.onNode(hasSetTextAction()).assertIsDisplayed().assertIsFocused()
    }
}
