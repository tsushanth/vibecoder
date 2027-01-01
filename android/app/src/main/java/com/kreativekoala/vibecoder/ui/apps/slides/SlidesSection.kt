package com.kreativekoala.vibecoder.ui.apps.slides

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.SlidesFormat
import com.kreativekoala.vibecoder.data.repository.SlidesRepository
import com.kreativekoala.vibecoder.data.repository.SlidesResult
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * On a slide deck: Present (the project's preview, as for any app) and the deck saved as a PowerPoint or a PDF file through the
 * system's save dialog. Draws nothing unless the server offers slides and says this project is a deck.
 */
@Composable
fun SlidesSection(projectId: String, projectTitle: String?, onPresent: () -> Unit, modifier: Modifier = Modifier, viewModel: SlidesViewModel = hiltViewModel()) {
    val c = viewModel.controller
    LaunchedEffect(projectId) { c.bind(projectId) }
    val s by c.state.collectAsState()
    val context = LocalContext.current
    val resolver = context.contentResolver
    // registered before the deck check, so a file picked after Android closed the app behind the save dialog still arrives
    val pptxSaver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(SlidesFormat.PPTX.mime)) { uri ->
        if (uri != null) viewModel.saveTo(projectId, SlidesFormat.PPTX, resolver, uri)
    }
    val pdfSaver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(SlidesFormat.PDF.mime)) { uri ->
        if (uri != null) viewModel.saveTo(projectId, SlidesFormat.PDF, resolver, uri)
    }
    if (!s.isDeck && s.saving == null && s.result == null) return

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(
            onClick = onPresent, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp),
            colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
        ) { Text(stringResource(R.string.slides_present)) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(
                onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "slides_pptx") { pptxSaver.launch(SlidesRepository.fileName(projectTitle, SlidesFormat.PPTX)) } },
                enabled = s.saving == null, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp)
            ) { Text(stringResource(if (s.saving == SlidesFormat.PPTX) R.string.code_downloading else R.string.slides_download_pptx), color = VibePurple) }
            OutlinedButton(
                onClick = { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "slides_pdf") { pdfSaver.launch(SlidesRepository.fileName(projectTitle, SlidesFormat.PDF)) } },
                enabled = s.saving == null, modifier = Modifier.weight(1f), shape = RoundedCornerShape(10.dp)
            ) { Text(stringResource(if (s.saving == SlidesFormat.PDF) R.string.code_downloading else R.string.slides_download_pdf), color = VibePurple) }
        }
        s.result?.let { r ->
            val ok = r == SlidesResult.OK
            Text(
                stringResource(resultText(r)),
                style = MaterialTheme.typography.bodySmall,
                color = if (ok) VibeGreen else MaterialTheme.colorScheme.error
            )
        }
    }
}

internal fun resultText(r: SlidesResult): Int = when (r) {
    SlidesResult.OK -> R.string.code_downloaded
    SlidesResult.NOT_DECK -> R.string.slides_err_not_deck
    SlidesResult.PDF_FAILED -> R.string.slides_err_pdf
    SlidesResult.NETWORK -> R.string.code_error_network
    SlidesResult.FAILED -> R.string.code_error_unknown
    SlidesResult.SIGN_IN -> R.string.err_sign_in_changes
}
