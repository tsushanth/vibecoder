package com.kreativekoala.vibecoder.ui.preview

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.util.ZipExtractor
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import java.io.File
import javax.inject.Inject

enum class VersionPreviewError { SIGN_IN, NOT_FOUND, UNAVAILABLE }

sealed class VersionPreviewState {
    data object Closed : VersionPreviewState()
    data class Loading(val sha: String, val label: String) : VersionPreviewState()
    data class Ready(val sha: String, val label: String, val dir: File) : VersionPreviewState()
    data class Failed(val sha: String, val label: String, val error: VersionPreviewError) : VersionPreviewState()
}

/** Plain class so it can be unit-tested. [fetch] returns the extracted folder or an error; [discard] removes a folder no longer shown. */
class VersionPreviewController(
    private val scope: CoroutineScope,
    private val fetch: suspend (projectId: String, sha: String) -> Result<File>,
    private val discard: (File) -> Unit = {}
) {
    private val _state = MutableStateFlow<VersionPreviewState>(VersionPreviewState.Closed)
    val state: StateFlow<VersionPreviewState> = _state
    private var job: Job? = null

    fun open(projectId: String, sha: String, label: String) {
        close()
        _state.value = VersionPreviewState.Loading(sha, label)
        job = scope.launch {
            val r = fetch(projectId, sha)
            val now = _state.value
            if (now !is VersionPreviewState.Loading || now.sha != sha) { r.getOrNull()?.let(discard); return@launch }
            _state.value = r.fold(
                { VersionPreviewState.Ready(sha, label, it) },
                { VersionPreviewState.Failed(sha, label, (it as? VersionPreviewFailure)?.error ?: VersionPreviewError.UNAVAILABLE) }
            )
        }
    }

    fun close() {
        job?.cancel(); job = null
        (_state.value as? VersionPreviewState.Ready)?.dir?.let(discard)
        _state.value = VersionPreviewState.Closed
    }
}

class VersionPreviewFailure(val error: VersionPreviewError) : Exception()

fun versionPreviewError(status: Int): VersionPreviewError = when (status) {
    401, 403 -> VersionPreviewError.SIGN_IN
    400, 404 -> VersionPreviewError.NOT_FOUND
    else -> VersionPreviewError.UNAVAILABLE
}

@HiltViewModel
class VersionPreviewViewModel @Inject constructor(api: VibeBuildApi, @ApplicationContext context: Context) : ViewModel() {
    val controller = VersionPreviewController(viewModelScope, fetch = { projectId, sha ->
        try {
            val bundle = api.getVersionBundle(projectId, sha).bundle
            if (bundle.isNullOrEmpty()) Result.failure(VersionPreviewFailure(VersionPreviewError.UNAVAILABLE))
            else Result.success(withContext(Dispatchers.IO) { ZipExtractor.extractBundle(bundle, context.cacheDir) })
        } catch (e: CancellationException) { throw e } catch (e: HttpException) {
            Result.failure(VersionPreviewFailure(versionPreviewError(e.code())))
        } catch (e: Exception) { Result.failure(VersionPreviewFailure(VersionPreviewError.UNAVAILABLE)) }
    }, discard = { dir -> runCatching { dir.deleteRecursively() } })

    override fun onCleared() { controller.close() }
}

/** Full-screen look at an older version with one tap to restore it. Nothing changes until Restore. */
@Composable
fun VersionPreviewDialog(state: VersionPreviewState, isReverting: Boolean, onRestore: (String) -> Unit, onClose: () -> Unit) {
    val (sha, label) = when (state) {
        is VersionPreviewState.Loading -> state.sha to state.label
        is VersionPreviewState.Ready -> state.sha to state.label
        is VersionPreviewState.Failed -> state.sha to state.label
        VersionPreviewState.Closed -> return
    }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = DarkBackground) {
            Column(Modifier.fillMaxSize().systemBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(label, style = MaterialTheme.typography.titleMedium, color = TextPrimary, fontWeight = FontWeight.SemiBold)
                        Text(stringResource(R.string.version_preview_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                    }
                    TextButton(onClick = onClose) { Text(stringResource(R.string.version_preview_close), color = TextSecondary) }
                }
                // above the preview: below it, the WebView took the whole height on a phone and the button was never shown
                Button(
                    onClick = { onRestore(sha) },
                    enabled = !isReverting,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp).heightIn(min = 48.dp)
                ) { Text(stringResource(if (isReverting) R.string.version_restoring else R.string.version_preview_restore)) }
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    when (state) {
                        is VersionPreviewState.Loading -> CircularProgressIndicator(color = VibePurple)
                        is VersionPreviewState.Ready -> WebViewComposable(bundleDir = state.dir, modifier = Modifier.fillMaxSize())
                        is VersionPreviewState.Failed -> Text(
                            stringResource(when (state.error) {
                                VersionPreviewError.SIGN_IN -> R.string.version_preview_error_sign_in
                                VersionPreviewError.NOT_FOUND -> R.string.version_preview_error_not_found
                                VersionPreviewError.UNAVAILABLE -> R.string.version_preview_error_unavailable
                            }),
                            color = TextSecondary, modifier = Modifier.padding(24.dp)
                        )
                        VersionPreviewState.Closed -> Unit
                    }
                }
            }
        }
    }
}

@Composable
fun rememberVersionPreview(viewModel: VersionPreviewViewModel = hiltViewModel()): VersionPreviewController = viewModel.controller
