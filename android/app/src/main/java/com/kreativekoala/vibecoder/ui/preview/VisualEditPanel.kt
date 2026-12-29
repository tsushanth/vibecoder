package com.kreativekoala.vibecoder.ui.preview

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.QuickEditRequest
import com.kreativekoala.vibecoder.data.model.QuickEditSet
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.TextDecrease
import androidx.compose.material.icons.filled.TextIncrease
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * The picked element: change its text, or its text or background colour (each sent as a change scoped to it), or clear the pick.
 * With [quickEdit] (only while the server's modes say quickEdit) text, colour and the size control are saved straight away instead.
 */
@Composable
fun VisualEditPanel(el: PickedElement, enabled: Boolean, onSend: (String) -> Unit, onClear: () -> Unit,
                    quickEdit: (suspend (QuickEditRequest) -> QuickEditResult)? = null) {
    if (quickEdit != null) {
        QuickEditPanel(el, enabled, onSend, onClear, quickEdit)
        return
    }
    var text by remember(el) { mutableStateOf(el.text) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        PanelHeader(el, onClear)
        if (el.text.isNotEmpty()) {
            TextRow(text, { text = it.take(300) }, enabled = enabled && text.isNotBlank() && text.trim() != el.text) { onSend(VisualEdit.textChange(el, text)) }
        }
        SwatchRow(stringResource(R.string.visual_edit_text_colour), enabled) { onSend(VisualEdit.colourChange(el, background = false, hex = it)) }
        SwatchRow(stringResource(R.string.visual_edit_background), enabled) { onSend(VisualEdit.colourChange(el, background = true, hex = it)) }
        Text(stringResource(R.string.visual_edit_hint), color = TextTertiary, style = MaterialTheme.typography.labelSmall)
    }
}

/** What the quick-edit panel shows under the controls. */
private sealed class QuickStatus {
    object Idle : QuickStatus()
    object Saving : QuickStatus()
    object Saved : QuickStatus()
    /** The words to send as an AI change instead. */
    data class NotEditable(val words: String) : QuickStatus()
    object Failed : QuickStatus()
}

@Composable
private fun QuickEditPanel(el: PickedElement, enabled: Boolean, onSend: (String) -> Unit, onClear: () -> Unit,
                           quickEdit: suspend (QuickEditRequest) -> QuickEditResult) {
    val scope = rememberCoroutineScope()
    // what the element is now on the page (the server finds it by tag + text, so a saved text edit changes how it is found)
    var current by remember(el) { mutableStateOf(QuickEditPanelState.from(el)) }
    var text by remember(el) { mutableStateOf(el.text) }
    var status by remember(el) { mutableStateOf<QuickStatus>(QuickStatus.Idle) }
    var undo by remember(el) { mutableStateOf<QuickEditSet?>(null) }
    val busy = status == QuickStatus.Saving

    fun save(set: QuickEditSet, isUndo: Boolean) {
        val before = current
        val req = QuickEdit.request(el.tag, before.text, set)
        status = QuickStatus.Saving
        scope.launch {
            when (val r = quickEdit(req)) {
                is QuickEditResult.Saved -> {
                    current = before.after(req.set)
                    if (req.set.text != null) text = req.set.text
                    undo = if (isUndo) null else before.inverse(req.set)
                    status = QuickStatus.Saved
                }
                QuickEditResult.NotEditable -> status = QuickStatus.NotEditable(QuickEdit.fallbackWords(el, before.text, req.set))
                is QuickEditResult.Failed -> status = QuickStatus.Failed
            }
        }
    }

    LaunchedEffect(status) {
        if (status == QuickStatus.Saved) { delay(2500); if (status == QuickStatus.Saved) status = QuickStatus.Idle }
    }

    val canEdit = enabled && !busy
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        PanelHeader(el, onClear)
        if (el.text.isNotEmpty()) {
            TextRow(text, { text = it.take(300) }, enabled = canEdit && text.isNotBlank() && text.trim() != current.text) {
                save(QuickEditSet(text = text), isUndo = false)
            }
        }
        SwatchRow(stringResource(R.string.visual_edit_text_colour), canEdit) { save(QuickEditSet(color = it), isUndo = false) }
        SwatchRow(stringResource(R.string.visual_edit_background), canEdit) { save(QuickEditSet(background = it), isUndo = false) }
        current.size?.let { size ->
            SizeRow(size, canEdit) { larger ->
                val next = QuickEdit.step(size, larger)
                if (next != size) save(QuickEditSet(fontSize = next), isUndo = false)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            when (val s = status) {
                QuickStatus.Saving -> CircularProgressIndicator(Modifier.size(16.dp), color = VibePurple, strokeWidth = 2.dp)
                QuickStatus.Saved -> Text(stringResource(R.string.quick_edit_saved), color = SuccessGreen, style = MaterialTheme.typography.labelMedium)
                QuickStatus.Failed -> Text(stringResource(R.string.quick_edit_save_failed), color = ErrorRed, style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.weight(1f, fill = false))
                is QuickStatus.NotEditable, QuickStatus.Idle -> Unit
            }
            Spacer(Modifier.weight(1f))
            undo?.let { inv ->
                TextButton(onClick = { save(inv, isUndo = true) }, enabled = canEdit) { Text(stringResource(R.string.quick_edit_undo), color = VibePurple) }
            }
        }
        (status as? QuickStatus.NotEditable)?.let { ne ->
            Text(stringResource(R.string.quick_edit_not_editable), color = TextSecondary, style = MaterialTheme.typography.labelMedium)
            OutlinedButton(onClick = { onSend(ne.words) }, enabled = enabled) { Text(stringResource(R.string.quick_edit_send_as_change)) }
        }
        Text(stringResource(R.string.quick_edit_hint), color = TextTertiary, style = MaterialTheme.typography.labelSmall)
    }
}

@Composable
private fun PanelHeader(el: PickedElement, onClear: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.visual_edit_selected, VisualEdit.label(el)), color = TextPrimary, fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        TextButton(onClick = onClear) { Text(stringResource(R.string.visual_edit_clear), color = VibePurple) }
    }
}

@Composable
private fun TextRow(text: String, onText: (String) -> Unit, enabled: Boolean, onChange: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        OutlinedTextField(
            value = text, onValueChange = onText, singleLine = true, modifier = Modifier.weight(1f),
            label = { Text(stringResource(R.string.visual_edit_text_label)) },
            colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = VibePurple, cursorColor = VibePurple, focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary)
        )
        OutlinedButton(onClick = onChange, enabled = enabled) {
            Text(stringResource(R.string.visual_edit_change_text))
        }
    }
}

/** "Text size": the current size and A- / A+ (2 at a time, 8-96). */
@Composable
private fun SizeRow(size: Int, enabled: Boolean, onStep: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.quick_edit_text_size), color = TextSecondary, style = MaterialTheme.typography.labelMedium, modifier = Modifier.widthIn(min = 72.dp))
        val smaller = stringResource(R.string.quick_edit_smaller)
        val larger = stringResource(R.string.quick_edit_larger)
        OutlinedIconButton(onClick = { onStep(false) }, enabled = enabled && size > QuickEdit.MIN_SIZE, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Filled.TextDecrease, contentDescription = smaller, tint = TextPrimary)
        }
        Text(size.toString(), color = TextPrimary, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelLarge)
        OutlinedIconButton(onClick = { onStep(true) }, enabled = enabled && size < QuickEdit.MAX_SIZE, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Filled.TextIncrease, contentDescription = larger, tint = TextPrimary)
        }
    }
}

@Composable
private fun SwatchRow(label: String, enabled: Boolean, onPick: (String) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
        Text(label, color = TextSecondary, style = MaterialTheme.typography.labelMedium, modifier = Modifier.widthIn(min = 72.dp))
        VisualEdit.SWATCHES.forEach { hex ->
            val c = Color(android.graphics.Color.parseColor(hex))
            Box(
                Modifier.size(28.dp).clip(CircleShape).background(c).border(1.dp, DarkBorder, CircleShape)
                    .semantics { contentDescription = "$label $hex" }
                    .clickable(enabled = enabled) { onPick(hex) }
            )
        }
    }
}
