package com.kreativekoala.vibecoder.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.ui.components.TweakOutcomeCard
import com.kreativekoala.vibecoder.ui.create.BuildChatThread
import com.kreativekoala.vibecoder.ui.create.ChatStage
import com.kreativekoala.vibecoder.ui.create.CreateUiState
import com.kreativekoala.vibecoder.ui.create.TweakTurn
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/** The screens for a reply in words and for the builder's notes, and a finished build from a server that sends neither. */
class CollaboratorScreensTest {
    @get:Rule val rule = createComposeRule()

    private val calls = mutableListOf<String>()
    private val notes = BuildNotes(changed = "A counter that goes up when tapped.", unchecked = "Not tried yet.", next = "Add a reset button.")

    private fun show(initial: CreateUiState) {
        var state by mutableStateOf(initial)
        rule.setContent {
            VibeBuildTheme {
                BuildChatThread(
                    state = state, showUpsell = false,
                    onConfirmPlan = {}, onEditPrompt = {}, onCancel = {}, onOpenPreview = { calls += "preview" },
                    onPublish = {}, onNewApp = { calls += "new" }, onTweak = { _, _ -> }, onPublishOneTap = {}, onUpgrade = {},
                    onPromptChange = { state = state.copy(prompt = it) }, onSendPrompt = { calls += "send:${state.prompt}" }
                )
            }
        }
    }

    private fun ready() = CreateUiState(chatStage = ChatStage.Ready, chatPrompt = "a tap counter", previewUrl = "https://x.test/p", buildFinishedAtMs = 65_000L)

    @Test fun an_answer_is_shown_without_any_build() {
        show(CreateUiState(chatStage = ChatStage.Answered, chatPrompt = "hi", chatReply = "Hello! What should we build?"))
        rule.onNodeWithText("hi").assertIsDisplayed()
        rule.onNodeWithText("Hello! What should we build?").assertIsDisplayed()
        rule.onNodeWithText("Building your app").assertDoesNotExist()
        rule.onNodeWithText("Build complete").assertDoesNotExist()
        rule.onNodeWithText("Your app is ready").assertDoesNotExist()
        rule.onNodeWithContentDescription("Start").assertIsNotEnabled()
        rule.onNodeWithText("Reply, or describe an app to build").performTextInput("a todo list")
        rule.onNodeWithContentDescription("Start").performClick()
        rule.onNodeWithText("New app").performClick()
        assertEquals(listOf("send:a todo list", "new"), calls)
    }

    @Test fun notes_are_shown_after_a_build() {
        show(ready().copy(buildNotes = notes))
        listOf("What it does", notes.changed!!, "Not checked yet", notes.unchecked!!, "Next step", notes.next!!).forEach {
            rule.onNodeWithText(it).performScrollTo().assertIsDisplayed()
        }
    }

    @Test fun a_build_without_notes_looks_as_before() {
        show(ready())
        rule.onNodeWithText("Your app is ready").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Open live preview").performScrollTo().assertIsDisplayed()
        listOf("What it does", "What changed", "Not checked yet", "Next step").forEach { rule.onNodeWithText(it).assertDoesNotExist() }
    }

    @Test fun a_change_shows_its_notes_and_a_question_shows_its_answer() {
        show(
            ready().copy(
                tweakTurns = listOf(
                    TweakTurn("make it blue", true, notes = notes.copy(changed = "The button is blue.")),
                    TweakTurn("how do I share this?", true, reply = "Press Publish to get a link.")
                )
            )
        )
        rule.onNodeWithText("What changed").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("The button is blue.").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Done. Updated the preview (v2).").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Press Publish to get a link.").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Done. Updated the preview.").assertDoesNotExist() // the question changed nothing
    }

    @Test fun a_change_that_changed_nothing_does_not_say_done() {
        show(ready().copy(tweakTurns = listOf(TweakTurn("fix it", true, notes = BuildNotes(unchecked = "Not tried.", unchanged = true)))))
        rule.onNodeWithText("Nothing in the app was changed.").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Done. Updated the preview.").assertDoesNotExist()
        rule.onNodeWithText("What changed").assertDoesNotExist()
    }

    @Test fun the_preview_card_shows_an_answer_and_closes() {
        rule.setContent { VibeBuildTheme { TweakOutcomeCard(TweakOutcome(reply = "Press Publish."), { calls += "close" }) } }
        rule.onNodeWithText("Press Publish.").assertIsDisplayed()
        rule.onNodeWithContentDescription("Close").performClick()
        assertEquals(listOf("close"), calls)
    }
}
