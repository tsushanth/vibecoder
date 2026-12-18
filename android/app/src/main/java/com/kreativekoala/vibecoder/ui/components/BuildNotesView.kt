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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildNotes
import com.kreativekoala.vibecoder.data.model.TweakOutcome
import com.kreativekoala.vibecoder.ui.nextstep.NextStepChips
import com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * What the builder said after a build or a change: what it did, what nobody checked, a next step. The words come from the
 * server in the language of the request; only the headings are the app's. [isChange]: the notes are about a change.
 */
@Composable
fun BuildNotesView(notes: BuildNotes, isChange: Boolean, modifier: Modifier = Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (notes.unchanged) {
            Text(stringResource(R.string.build_notes_unchanged), color = TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        } else {
            NoteLine(stringResource(if (isChange) R.string.build_notes_changed else R.string.build_notes_built), notes.changed)
        }
        NoteLine(stringResource(R.string.build_notes_unchecked), notes.unchecked)
        NoteLine(stringResource(R.string.build_notes_next), notes.next)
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
