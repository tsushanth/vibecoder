package com.kreativekoala.vibecoder.ui.apps.dash

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.DashRules
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * A dashboard's actions for its owner: Open dashboard ([onOpen]: the live page, or the preview) and Replace data (a new spreadsheet
 * through the system picker; the charts stay and use the new rows, no AI change is used). Draws nothing unless the server's
 * dashboard mode is on and this project is a dashboard ([known] = this thread just built it as one).
 * [onReplaced] gets the new bundle so a preview on screen can show it.
 */
@Composable
fun DashSection(
    projectId: String,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
    known: Boolean = false,
    onReplaced: (String) -> Unit = {},
    onIsDashboard: (Boolean) -> Unit = {},
    viewModel: DashViewModel = hiltViewModel()
) {
    val c = viewModel.controller
    LaunchedEffect(projectId, known) { c.bind(projectId, known) }
    val s by c.state.collectAsState()
    LaunchedEffect(s.isDashboard) { onIsDashboard(s.isDashboard) }
    LaunchedEffect(s.newBundle) { s.newBundle?.let { onReplaced(it); c.bundleTaken() } }
    val context = LocalContext.current
    val resolver = context.contentResolver
    // registered before the dashboard check, so a file picked after Android closed the app behind the picker still arrives
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) viewModel.replaceFrom(projectId, resolver, uri)
    }
    if (!s.isDashboard && !s.replacing && s.problem == null && s.replacedName == null) return

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = onOpen, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
            ) { Text(stringResource(R.string.dash_open), maxLines = 1) }
            OutlinedButton(
                onClick = {
                    com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "dash_replace") { picker.launch(DashRules.PICKER_TYPES) }
                },
                enabled = !s.replacing, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp)
            ) {
                if (s.replacing) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), color = VibePurple, strokeWidth = 2.dp)
                    Spacer(Modifier.width(6.dp))
                }
                Text(stringResource(R.string.dash_replace), color = VibePurple, maxLines = 1)
            }
        }
        s.replacedName?.let {
            Text(
                stringResource(R.string.dash_replaced, it), style = MaterialTheme.typography.bodySmall, color = VibeGreen,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
            )
        }
        s.problem?.let {
            Text(
                stringResource(DashRules.message(it)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
            )
        }
    }
}
