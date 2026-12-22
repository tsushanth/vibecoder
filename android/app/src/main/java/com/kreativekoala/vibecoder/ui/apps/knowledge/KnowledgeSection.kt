package com.kreativekoala.vibecoder.ui.apps.knowledge

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.Gson
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.KnowledgeRequest
import com.kreativekoala.vibecoder.data.model.KnowledgeResponse
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.ui.theme.*
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import retrofit2.HttpException
import javax.inject.Inject

const val KNOWLEDGE_MAX = 1500

enum class KnowledgeError { SIGN_IN, TOO_LONG, CODE, URL, SECRET, OTHER }

data class KnowledgeState(
    val visible: Boolean = false,
    val loaded: Boolean = false,
    val saved: String = "",
    val draft: String = "",
    val saving: Boolean = false,
    val justSaved: Boolean = false,
    val error: KnowledgeError? = null
) { val changed: Boolean get() = loaded && draft.trim() != saved }

/** Outcome of one call: the stored text, hidden (server switch off), or an error. */
sealed class KnowledgeResult {
    data class Ok(val text: String) : KnowledgeResult()
    data object Hidden : KnowledgeResult()
    data class Failed(val error: KnowledgeError) : KnowledgeResult()
}

fun knowledgeError(status: Int, code: String?): KnowledgeError = when {
    status == 401 || status == 403 -> KnowledgeError.SIGN_IN
    code == "knowledge_too_long" -> KnowledgeError.TOO_LONG
    code == "prompt_code" -> KnowledgeError.CODE
    code == "prompt_url" -> KnowledgeError.URL
    code == "knowledge_secret" -> KnowledgeError.SECRET
    else -> KnowledgeError.OTHER
}

/** Plain class so it can be unit-tested; [read] and [save] never throw. */
class KnowledgeController(
    private val scope: CoroutineScope,
    private val read: suspend (projectId: String) -> KnowledgeResult,
    private val save: suspend (projectId: String, text: String) -> KnowledgeResult
) {
    private val _state = MutableStateFlow(KnowledgeState())
    val state: StateFlow<KnowledgeState> = _state
    private var projectId: String? = null

    fun bind(id: String) {
        if (projectId == id) return
        projectId = id
        _state.value = KnowledgeState(visible = true)
        scope.launch {
            when (val r = read(id)) {
                is KnowledgeResult.Ok -> if (projectId == id) _state.value = KnowledgeState(visible = true, loaded = true, saved = r.text, draft = r.text)
                KnowledgeResult.Hidden -> if (projectId == id) _state.value = KnowledgeState(visible = false)
                is KnowledgeResult.Failed -> if (projectId == id) _state.value = _state.value.copy(error = r.error)
            }
        }
    }

    fun edit(text: String) { _state.value = _state.value.copy(draft = text.take(KNOWLEDGE_MAX), justSaved = false, error = null) }

    fun submit() {
        val id = projectId ?: return
        val s = _state.value
        if (!s.changed || s.saving) return
        _state.value = s.copy(saving = true, error = null, justSaved = false)
        scope.launch {
            when (val r = save(id, s.draft)) {
                is KnowledgeResult.Ok -> _state.value = _state.value.copy(saving = false, saved = r.text, draft = r.text, justSaved = true)
                KnowledgeResult.Hidden -> _state.value = KnowledgeState(visible = false)
                is KnowledgeResult.Failed -> _state.value = _state.value.copy(saving = false, error = r.error)
            }
        }
    }
}

@HiltViewModel
class KnowledgeViewModel @Inject constructor(api: VibeBuildApi, private val auth: AuthRepository) : ViewModel() {
    private suspend fun call(block: suspend (String) -> KnowledgeResponse): KnowledgeResult {
        val userId = auth.currentUser?.uid ?: return KnowledgeResult.Failed(KnowledgeError.SIGN_IN)
        return try {
            KnowledgeResult.Ok(block(userId).knowledge.orEmpty())
        } catch (e: CancellationException) { throw e } catch (e: HttpException) {
            if (e.code() == 404 || e.code() == 403) KnowledgeResult.Hidden // off on the server, or not this person's app
            else {
                val code = try { Gson().fromJson(e.response()?.errorBody()?.string(), KnowledgeResponse::class.java)?.code } catch (_: Exception) { null }
                KnowledgeResult.Failed(knowledgeError(e.code(), code))
            }
        } catch (e: Exception) { KnowledgeResult.Failed(KnowledgeError.OTHER) }
    }

    val controller = KnowledgeController(
        viewModelScope,
        read = { id -> call { uid -> api.getKnowledge(id, uid) } },
        save = { id, text -> call { uid -> api.putKnowledge(id, KnowledgeRequest(uid, text)) } }
    )
}

@Composable
private fun errorText(e: KnowledgeError): String = stringResource(
    when (e) {
        KnowledgeError.SIGN_IN -> R.string.knowledge_error_sign_in
        KnowledgeError.TOO_LONG -> R.string.knowledge_error_too_long
        KnowledgeError.CODE -> R.string.knowledge_error_code
        KnowledgeError.URL -> R.string.knowledge_error_url
        KnowledgeError.SECRET -> R.string.knowledge_error_secret
        KnowledgeError.OTHER -> R.string.knowledge_error_other
    }
)

/** "Instructions for every change" on the app page (creator only). Hides itself when the server does not offer it. */
@Composable
fun KnowledgeSection(projectId: String, modifier: Modifier = Modifier, viewModel: KnowledgeViewModel = hiltViewModel()) {
    val c = viewModel.controller
    LaunchedEffect(projectId) { c.bind(projectId) }
    val s by c.state.collectAsState()
    if (!s.visible) return
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.knowledge_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary, fontWeight = FontWeight.SemiBold)
            Text(stringResource(R.string.knowledge_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            OutlinedTextField(
                value = s.draft,
                onValueChange = c::edit,
                enabled = s.loaded && !s.saving,
                placeholder = { Text(stringResource(R.string.knowledge_placeholder)) },
                minLines = 3,
                maxLines = 8,
                modifier = Modifier.fillMaxWidth(),
                supportingText = { Text(stringResource(R.string.knowledge_count, s.draft.length, KNOWLEDGE_MAX)) }
            )
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = c::submit, enabled = s.changed && !s.saving, shape = RoundedCornerShape(10.dp)) {
                    Text(stringResource(if (s.saving) R.string.knowledge_saving else R.string.knowledge_save))
                }
            }
            when {
                s.error != null -> Text(errorText(s.error!!), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                s.justSaved -> Text(stringResource(R.string.knowledge_saved), style = MaterialTheme.typography.bodySmall, color = VibeGreen)
            }
        }
    }
}
