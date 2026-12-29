package com.kreativekoala.vibecoder.ui.apps.code

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.CodeFailure
import com.kreativekoala.vibecoder.data.repository.CodeRepository
import com.kreativekoala.vibecoder.ui.theme.*

/** "Code" card on a project: read the app's current files and save them as a ZIP. Creator only; hidden when the server does not offer it. */
@Composable
fun CodeSection(projectId: String, projectTitle: String?, modifier: Modifier = Modifier, viewModel: CodeViewModel = hiltViewModel()) {
    val c = viewModel.controller
    LaunchedEffect(projectId) { c.bind(projectId) }
    val s by c.state.collectAsState()
    if (!s.visible) return
    val context = LocalContext.current
    val resolver = context.contentResolver
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        if (uri != null) viewModel.saveTo(projectId, resolver, uri)
    }

    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.code_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary, fontWeight = FontWeight.SemiBold)
            Text(stringResource(R.string.code_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { c.openViewer() }, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.code_show)) }
                OutlinedButton(
                    onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "code_zip") { saver.launch(CodeRepository.zipFileName(projectTitle)) } },
                    enabled = !s.downloading,
                    shape = RoundedCornerShape(10.dp)
                ) { Text(stringResource(if (s.downloading) R.string.code_downloading else R.string.code_download)) }
            }
            when (s.downloaded) {
                true -> Text(stringResource(R.string.code_downloaded), style = MaterialTheme.typography.bodySmall, color = VibeGreen)
                false -> Text(failureText(s.downloadError ?: CodeFailure.OTHER), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                null -> Unit
            }
        }
    }

    if (s.open) CodeViewerDialog(s, c)
}

@Composable
private fun CodeViewerDialog(s: CodeState, c: CodeController) {
    Dialog(onDismissRequest = { c.closeViewer() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = DarkBackground) {
            Column(Modifier.fillMaxSize().padding(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.code_title), style = MaterialTheme.typography.titleMedium, color = TextPrimary, modifier = Modifier.weight(1f))
                    IconButton(onClick = { c.closeViewer() }) { Icon(Icons.Default.Close, contentDescription = stringResource(R.string.code_close), tint = TextPrimary) }
                }
                when {
                    s.loading -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = VibePurple) }
                    s.error != null -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(failureText(s.error), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                        if (s.error != CodeFailure.SIGN_IN) OutlinedButton(onClick = { c.load() }) { Text(stringResource(R.string.code_retry)) }
                    }
                    s.listing != null -> {
                        val files = s.listing.files
                        // file list on top (a few rows high), the chosen file below
                        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 180.dp).background(DarkSurfaceVariant, RoundedCornerShape(10.dp))) {
                            items(files, key = { it.path }) { f ->
                                Row(
                                    Modifier.fillMaxWidth().clickable { c.select(f.path) }
                                        .background(if (f.path == s.selected) DarkSurface else androidx.compose.ui.graphics.Color.Transparent)
                                        .padding(horizontal = 12.dp, vertical = 8.dp)
                                ) {
                                    Text(f.path, color = TextPrimary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                        fontWeight = if (f.path == s.selected) FontWeight.SemiBold else FontWeight.Normal, modifier = Modifier.weight(1f))
                                    Text(formatBytes(f.size), color = TextTertiary, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                        if (s.listing.skippedCount > 0) {
                            Text(stringResource(R.string.code_skipped, s.listing.skippedCount), color = TextTertiary, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(top = 4.dp))
                        }
                        Spacer(Modifier.height(8.dp))
                        val file = files.firstOrNull { it.path == s.selected }
                        Box(Modifier.fillMaxSize().background(DarkSurfaceVariant, RoundedCornerShape(10.dp)).padding(10.dp)) {
                            when {
                                file == null -> Text(stringResource(R.string.code_pick_file), color = TextSecondary)
                                file.content == null -> Text(stringResource(if (file.tooLarge) R.string.code_too_large else R.string.code_not_text), color = TextSecondary)
                                // Shown as plain text only; nothing in a file is run or rendered.
                                else -> SelectionContainer {
                                    Text(
                                        file.content,
                                        fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 16.sp, color = TextPrimary, softWrap = false,
                                        modifier = Modifier.verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun failureText(f: CodeFailure): String = stringResource(
    when (f) {
        CodeFailure.SIGN_IN -> R.string.code_error_sign_in
        CodeFailure.NO_FILES -> R.string.code_error_no_files
        CodeFailure.BUSY -> R.string.code_error_busy
        CodeFailure.RATE_LIMITED -> R.string.code_error_rate_limited
        CodeFailure.UNREADABLE -> R.string.code_error_unreadable
        CodeFailure.UNAVAILABLE, CodeFailure.HIDDEN -> R.string.code_error_unavailable
        CodeFailure.NETWORK -> R.string.code_error_network
        CodeFailure.OTHER -> R.string.code_error_unknown
    }
)

internal fun formatBytes(n: Long): String {
    if (n < 1024) return "$n" + " B"
    if (n < 1024 * 1024) return if (n < 10 * 1024) String.format(java.util.Locale.US, "%.1f KB", n / 1024.0) else "${n / 1024}" + " KB"
    return String.format(java.util.Locale.US, "%.1f MB", n / (1024.0 * 1024.0))
}
