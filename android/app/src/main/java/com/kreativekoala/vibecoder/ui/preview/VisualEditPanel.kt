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
import com.kreativekoala.vibecoder.ui.theme.*

/** The picked element: change its text, or its text or background colour (each sent as a change scoped to it), or clear the pick. */
@Composable
fun VisualEditPanel(el: PickedElement, enabled: Boolean, onSend: (String) -> Unit, onClear: () -> Unit) {
    var text by remember(el) { mutableStateOf(el.text) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.visual_edit_selected, VisualEdit.label(el)), color = TextPrimary, fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            TextButton(onClick = onClear) { Text(stringResource(R.string.visual_edit_clear), color = VibePurple) }
        }
        if (el.text.isNotEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedTextField(
                    value = text, onValueChange = { text = it.take(300) }, singleLine = true, modifier = Modifier.weight(1f),
                    label = { Text(stringResource(R.string.visual_edit_text_label)) },
                    colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = VibePurple, cursorColor = VibePurple, focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary)
                )
                OutlinedButton(onClick = { onSend(VisualEdit.textChange(el, text)) }, enabled = enabled && text.isNotBlank() && text.trim() != el.text) {
                    Text(stringResource(R.string.visual_edit_change_text))
                }
            }
        }
        SwatchRow(stringResource(R.string.visual_edit_text_colour), enabled) { onSend(VisualEdit.colourChange(el, background = false, hex = it)) }
        SwatchRow(stringResource(R.string.visual_edit_background), enabled) { onSend(VisualEdit.colourChange(el, background = true, hex = it)) }
        Text(stringResource(R.string.visual_edit_hint), color = TextTertiary, style = MaterialTheme.typography.labelSmall)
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
