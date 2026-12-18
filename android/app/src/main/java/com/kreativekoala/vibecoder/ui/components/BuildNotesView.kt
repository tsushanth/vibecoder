package com.kreativekoala.vibecoder.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.SelfTestList
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.ui.nextstep.NextStepChips
import com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * What the builder said after a build or a change: what it did, what nobody checked, a next step. The words come from the
 * server in the language of the request; only the headings are the app's. [isChange]: the notes are about a change.
 * [selfTest]: what the build server tried on a new app. With it, the builder's own "not checked" words are headed as what to try
 * yourself, so the screen never says both that the app was checked and that nobody has tried it.
 */
@Composable
fun BuildNotesView(notes: BuildNotes, isChange: Boolean, modifier: Modifier = Modifier, selfTest: SelfTestList? = null) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (notes.unchanged) {
            Text(stringResource(R.string.build_notes_unchanged), color = TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        } else {
            NoteLine(stringResource(if (isChange) R.string.build_notes_changed else R.string.build_notes_built), notes.changed)
        }
        if (selfTest != null && selfTest.hasContent) SelfTestView(selfTest)
        NoteLine(stringResource(if (selfTest != null) R.string.build_notes_try_yourself else R.string.build_notes_unchecked), notes.unchecked)
        NoteLine(stringResource(R.string.build_notes_next), notes.next)
    }
}

/** The self-test list: tried (passed or fixed automatically), did not work, could not be tried. */
@Composable
private fun SelfTestView(list: SelfTestList) {
    val passed = stringResource(R.string.build_self_test_passed)
    val repaired = stringResource(R.string.build_self_test_repaired)
    val notWorking = stringResource(R.string.build_self_test_not_working)
    val untested = stringResource(R.string.build_self_test_untested)
    SelfTestBlock(stringResource(R.string.build_self_test_tested), list.tested.map { Triple("✓", if (it.status == "repaired") repaired else passed, it.text) }, SuccessGreen)
    SelfTestBlock(stringResource(R.string.build_self_test_failed), list.failed.map { Triple("✗", notWorking, it.text) }, ErrorRed)
    SelfTestBlock(untested, list.untested.map { Triple("–", untested, it) }, TextTertiary)
    if (list.machine) Text(stringResource(R.string.build_self_test_machine), color = TextTertiary, fontSize = 11.sp)
}

@Composable
private fun SelfTestBlock(heading: String, lines: List<Triple<String, String, String>>, tone: androidx.compose.ui.graphics.Color) {
    if (lines.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(heading, color = TextTertiary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        for ((mark, label, words) in lines) {
            // The mark is read out as its label ("Worked", "Fixed automatically", ...), then the sentence.
            Row(Modifier.semantics(mergeDescendants = true) { contentDescription = "$label: $words" }) {
                Text(mark, color = tone, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.width(16.dp))
                Text(words, color = TextSecondary, fontSize = 13.sp)
            }
        }
    }
}

@Composable
private fun NoteLine(heading: String, words: String?) {
    if (words.isNullOrBlank()) return
    Column {
        Text(heading, color = TextTertiary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        Text(words, color = TextSecondary, fontSize = 13.sp)
    }
}

/** What the last change came back with, shown where the change was typed outside the build chat. Long words scroll; the suggestions under them always show in full. */
@Composable
fun TweakOutcomeCard(
    outcome: TweakOutcome,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    /** Sends a suggestion chip's text as the next change request; without it no chips are shown. */
    onNextStep: ((String) -> Unit)? = null,
    /** False while a change is running: the chips are shown but cannot be tapped. */
    chipsEnabled: Boolean = true,
    /** True where the card shares the screen with the preview: the words then scroll after about a fifth of the screen height. */
    compact: Boolean = false,
) {
    // The suggestions belong to this outcome only: a tap uses them up, and the next outcome is a new set.
    var used by remember(outcome) { mutableStateOf(false) }
    // One key per outcome (not per time the card enters the screen), so closing the preview onto the detail screen, or turning
    // the phone, does not count the same chips as shown a second time.
    val chipKey = remember(outcome) { "outcome:${outcome.id}" }
    // Only the words scroll, and only when they are long: the suggestions below them are never cut off or scrolled to. On the
    // preview screen the card shares the column with the preview, so the words are kept short enough to leave it some room;
    // on the detail page, which scrolls as a whole, they are shown in full.
    val screenHeightDp = LocalConfiguration.current.screenHeightDp
    val wordsMaxHeight = (screenHeightDp * 0.18f).dp.coerceAtLeast(120.dp)
    Row(
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(DarkSurfaceVariant)
            .border(1.dp, DarkBorder, RoundedCornerShape(16.dp)).padding(start = 14.dp),
        verticalAlignment = Alignment.Top
    ) {
        Column(Modifier.weight(1f).padding(vertical = 12.dp)) {
            // (Not scrollable when not compact: the page around it scrolls, and a scroll inside a scroll cannot measure its height.)
            val wordsModifier = if (compact) Modifier.heightIn(max = wordsMaxHeight).verticalScroll(rememberScrollState()) else Modifier
            Column(wordsModifier) {
                val reply = outcome.reply
                val notes = outcome.notes
                when {
                    reply != null -> SelectionContainer { Text(reply, color = TextPrimary, fontSize = 14.sp) }
                    notes != null -> BuildNotesView(notes, isChange = true)
                    else -> Text(stringResource(R.string.build_chat_tweak_done), color = TextPrimary, fontSize = 14.sp)
                }
            }
            if (onNextStep != null && !used && outcome.reply == null && outcome.nextSteps.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                NextStepChips(
                    eventKey = chipKey,
                    items = outcome.nextSteps,
                    enabled = chipsEnabled,
                    onTap = { slot, item, text ->
                        NextStepEvents.suggestTapped(slot, item.id)
                        used = true
                        onNextStep(text)
                    }
                )
            }
        }
        IconButton(onClick = onDismiss) {
            Icon(Icons.Default.Close, contentDescription = stringResource(R.string.close), tint = TextTertiary, modifier = Modifier.size(18.dp))
        }
    }
}
