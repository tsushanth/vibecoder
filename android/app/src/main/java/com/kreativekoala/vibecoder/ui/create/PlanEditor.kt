package com.kreativekoala.vibecoder.ui.create

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildPlan
import com.kreativekoala.vibecoder.ui.theme.*

/** The outline in editable form: what the app is, its features (change, remove, add), its style. */
@Composable
fun PlanEditor(plan: BuildPlan, onBuild: (BuildPlan) -> Unit, onCancel: () -> Unit, @androidx.annotation.StringRes buildLabel: Int = R.string.plan_edit_build) {
    var summary by rememberSaveable { mutableStateOf(plan.summary) }
    val features = remember { mutableStateListOf<String>().apply { addAll(plan.features.orEmpty()) } }
    var extra by rememberSaveable { mutableStateOf("") }
    var style by rememberSaveable { mutableStateOf(plan.style) }
    val colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = VibePurple, cursorColor = VibePurple, focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary)
    val draft = PlanPolicy.cleanEdited(BuildPlan(summary, features.toList() + extra, style))

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = summary, onValueChange = { summary = it.take(PlanPolicy.MAX_SUMMARY) },
            label = { Text(stringResource(R.string.plan_edit_summary)) }, colors = colors, modifier = Modifier.fillMaxWidth(), minLines = 2
        )
        Text(stringResource(R.string.plan_edit_features), color = TextSecondary, style = MaterialTheme.typography.labelMedium)
        features.forEachIndexed { i, f ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = f, onValueChange = { features[i] = it.take(PlanPolicy.MAX_FEATURE) }, singleLine = true, colors = colors,
                    modifier = Modifier.weight(1f)
                )
                IconButton(onClick = { features.removeAt(i) }) {
                    Icon(Icons.Default.Close, contentDescription = stringResource(R.string.plan_edit_remove_feature, i + 1), tint = TextSecondary)
                }
            }
        }
        if (features.size < PlanPolicy.MAX_FEATURES) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = extra, onValueChange = { extra = it.take(PlanPolicy.MAX_FEATURE) }, singleLine = true, colors = colors,
                    placeholder = { Text(stringResource(R.string.plan_edit_add_placeholder), color = TextTertiary) }, modifier = Modifier.weight(1f)
                )
                TextButton(onClick = { if (extra.isNotBlank()) { features.add(extra.trim()); extra = "" } }, enabled = extra.isNotBlank()) {
                    Text(stringResource(R.string.plan_edit_add), color = VibePurple)
                }
            }
        }
        OutlinedTextField(
            value = style, onValueChange = { style = it.take(PlanPolicy.MAX_STYLE) }, singleLine = true,
            label = { Text(stringResource(R.string.plan_edit_style)) }, colors = colors, modifier = Modifier.fillMaxWidth()
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { draft?.let(onBuild) }, enabled = draft != null, colors = ButtonDefaults.buttonColors(containerColor = VibePurple)) {
                Text(stringResource(buildLabel))
            }
            OutlinedButton(onClick = onCancel) { Text(stringResource(R.string.plan_edit_cancel), color = TextSecondary) }
        }
    }
}

/** The steps for a big change: edit or remove any, then make the change with them, without them, or cancel. */
@Composable
fun ChangePlanEditor(summary: String, steps: List<String>, onGo: (List<String>) -> Unit, onDirect: () -> Unit, onCancel: () -> Unit) {
    val list = remember(steps) { mutableStateListOf<String>().apply { addAll(steps) } }
    val colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = VibePurple, cursorColor = VibePurple, focusedTextColor = TextPrimary, unfocusedTextColor = TextPrimary)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.change_plan_title), color = TextPrimary, style = MaterialTheme.typography.titleSmall)
        if (summary.isNotBlank()) Text(summary, color = TextSecondary, style = MaterialTheme.typography.bodySmall)
        list.forEachIndexed { i, s ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Never single line: a long step wraps so all of it shows.
                OutlinedTextField(value = s, onValueChange = { list[i] = it.take(PlanPolicy.MAX_STEP) }, colors = colors, modifier = Modifier.weight(1f), textStyle = MaterialTheme.typography.bodySmall, singleLine = false, minLines = 1, maxLines = Int.MAX_VALUE)
                IconButton(onClick = { list.removeAt(i) }) {
                    Icon(Icons.Default.Close, contentDescription = stringResource(R.string.change_plan_remove_step, i + 1), tint = TextSecondary)
                }
            }
        }
        // Stacked full width, so neither label wraps onto two lines in a narrow dialog or a long language.
        Button(onClick = { onGo(list.toList()) }, colors = ButtonDefaults.buttonColors(containerColor = VibePurple), modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.change_plan_go), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        OutlinedButton(onClick = onDirect, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.change_plan_direct), color = TextSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = onCancel) { Text(stringResource(R.string.change_plan_cancel), color = VibePurple) }
    }
}
