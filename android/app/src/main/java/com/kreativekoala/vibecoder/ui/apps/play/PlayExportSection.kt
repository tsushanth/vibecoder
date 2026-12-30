package com.kreativekoala.vibecoder.ui.apps.play

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Shop
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.PlayRules
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * "Download for Google Play", next to the APK download. Draws nothing unless the server offers it (modes aabExport).
 * First release: the package name (once); the zip carries a new upload key. Update: the .jks and its password, sent once.
 * The zip is saved through the system's save dialog.
 */
@Composable
fun PlayExportSection(projectId: String, modifier: Modifier = Modifier, enabled: Boolean = true, viewModel: PlayExportViewModel = hiltViewModel()) {
    val c = viewModel.controller
    LaunchedEffect(projectId) { c.bind(projectId) }
    val s by c.state.collectAsState()
    val context = LocalContext.current
    val resolver = context.contentResolver
    // registered before the mode check, so a file picked after Android closed the app behind the dialog still arrives
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        if (uri != null) viewModel.saveTo(projectId, resolver, uri)
    }
    val keyPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) viewModel.pickKey(resolver, uri)
    }
    LaunchedEffect(s.askSave) {
        s.askSave?.let { name ->
            c.saveAsked()
            if (!com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "play_save") { saver.launch(name) }) c.close()
        }
    }
    if (!s.offered && s.doneKind == null) return

    if (!s.open) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            OutlinedButton(
                onClick = { c.open() }, enabled = enabled, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp),
                contentPadding = PaddingValues(vertical = 14.dp)
            ) {
                Icon(Icons.Default.Shop, contentDescription = null, tint = VibePurple, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.play_button), color = VibePurple, fontWeight = FontWeight.SemiBold)
            }
            DoneNote(s.doneKind)
        }
        return
    }

    Card(
        modifier = modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, DarkBorder),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.play_button), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
            Text(stringResource(R.string.play_intro), color = TextSecondary, fontSize = 13.sp)

            val info = s.info
            if (info == null) {
                if (s.infoFailed) ErrorLine(stringResource(R.string.play_err_failed))
                else CircularProgressIndicator(modifier = Modifier.size(20.dp), color = VibePurple, strokeWidth = 2.dp)
                TextButton(onClick = { c.close() }) { Text(stringResource(R.string.play_cancel), color = TextSecondary) }
                return@Column
            }

            if (info.locked) {
                Text(stringResource(R.string.play_package_locked, info.packageName), color = TextPrimary, fontSize = 14.sp)
            } else {
                OutlinedTextField(
                    value = s.packageName, onValueChange = { c.setPackage(it) }, singleLine = true, enabled = !s.busy,
                    label = { Text(stringResource(R.string.play_package_label)) },
                    supportingText = { Text(stringResource(R.string.play_package_hint)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            Column {
                ModeRow(selected = !s.update, text = stringResource(R.string.play_first), enabled = !s.busy) { c.setUpdate(false) }
                ModeRow(selected = s.update, text = stringResource(R.string.play_update), enabled = !s.busy) { c.setUpdate(true) }
            }

            if (!s.update) {
                Text(stringResource(R.string.play_first_hint), color = TextTertiary, fontSize = 12.sp)
            } else {
                OutlinedButton(
                    onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "play_key") { keyPicker.launch(PlayRules.KEY_PICKER_TYPES) } },
                    enabled = !s.busy, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(Icons.Default.Key, contentDescription = null, tint = VibePurple, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(s.keyName ?: stringResource(R.string.play_key_label), color = VibePurple, maxLines = 1)
                }
                OutlinedTextField(
                    value = s.password, onValueChange = { c.setPassword(it) }, singleLine = true, enabled = !s.busy,
                    label = { Text(stringResource(R.string.play_password_label)) },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password),
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = s.alias, onValueChange = { c.setAlias(it) }, singleLine = true, enabled = !s.busy,
                    label = { Text(stringResource(R.string.play_alias_label)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
                    modifier = Modifier.fillMaxWidth()
                )
                Text(stringResource(R.string.play_key_hint), color = TextTertiary, fontSize = 12.sp)
            }

            Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                if (s.busy) Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), color = VibePurple, strokeWidth = 2.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.play_building), color = TextSecondary, fontSize = 13.sp)
                }
                s.problem?.let { ErrorLine(stringResource(PlayRules.message(it))) }
                DoneNote(s.doneKind)
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { c.submit() }, enabled = !s.busy && enabled,
                    colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
                ) { Text(stringResource(R.string.play_download)) }
                OutlinedButton(onClick = { c.close() }, enabled = !s.busy) { Text(stringResource(R.string.play_cancel), color = TextSecondary) }
            }
        }
    }
}

@Composable
private fun ModeRow(selected: Boolean, text: String, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled, colors = RadioButtonDefaults.colors(selectedColor = VibePurple))
        Spacer(Modifier.width(8.dp))
        Text(text, color = TextPrimary, fontSize = 14.sp)
    }
}

@Composable
private fun DoneNote(kind: String?) {
    kind ?: return
    Text(
        stringResource(if (kind == "update") R.string.play_done_update else R.string.play_done_first),
        color = VibeGreen, fontSize = 13.sp
    )
}

@Composable
private fun ErrorLine(text: String) {
    Text(text, color = MaterialTheme.colorScheme.error, fontSize = 13.sp)
}
