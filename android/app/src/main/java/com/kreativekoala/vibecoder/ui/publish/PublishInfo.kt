package com.kreativekoala.vibecoder.ui.publish

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildLimitsResponse
import com.kreativekoala.vibecoder.data.model.SecurityCheckResponse
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.ui.theme.TextSecondary
import com.kreativekoala.vibecoder.ui.theme.VibeOrange
import com.kreativekoala.vibecoder.ui.theme.VibePurple
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The address a published app gets (same form as the server's deploy route). */
object PublishLink {
    const val DOMAIN = "vibebuild.cc"
    fun forSubdomain(subdomain: String): String = "https://$subdomain.$DOMAIN"
}

/** One finding of GET api/projects/{id}/security-check, in the order the card shows them. */
enum class SecurityFinding(val wire: String) {
    PUBLIC_ADMIN("public_admin"),
    SECRET_IN_CODE("secret_in_code"),
    ANYONE_CAN_DELETE("anyone_can_delete");

    companion object {
        fun fromWire(kind: String?): SecurityFinding? = entries.firstOrNull { it.wire == kind }
    }
}

object PublishSafety {
    /**
     * What the security line shows: null hides it (no answer, or the server did not check), an empty list is "No security findings",
     * otherwise one line per kind (a kind found in several files is one line). Kinds this app does not know are not shown; if every
     * finding is of an unknown kind the line is hidden rather than claiming there are none.
     */
    fun findings(response: SecurityCheckResponse?): List<SecurityFinding>? {
        if (response == null || !response.checked) return null
        val raw = response.findings.orEmpty()
        val known = raw.mapNotNull { SecurityFinding.fromWire(it?.kind) }.distinct().sortedBy { it.ordinal }
        if (raw.isNotEmpty() && known.isEmpty()) return null
        return known
    }

    fun textRes(finding: SecurityFinding): Int = when (finding) {
        SecurityFinding.PUBLIC_ADMIN -> R.string.publish_security_public_admin
        SecurityFinding.SECRET_IN_CODE -> R.string.publish_security_secret_in_code
        SecurityFinding.ANYONE_CAN_DELETE -> R.string.publish_security_anyone_can_delete
    }
}

/** "29 of 30 builds left today": the numbers, or null when the line should be hidden. */
object BuildLimitsLine {
    data class Left(val left: Int, val limit: Int)

    fun from(response: BuildLimitsResponse?): Left? {
        val builds = response?.builds ?: return null
        val limit = builds.limit ?: return null
        if (limit <= 0) return null
        val left = builds.left ?: builds.used?.let { limit - it } ?: return null
        return Left(left.coerceIn(0, limit), limit)
    }
}

@HiltViewModel
class PublishInfoViewModel @Inject constructor(private val api: VibeBuildApi) : ViewModel() {
    private val _findings = MutableStateFlow<List<SecurityFinding>?>(null)
    val findings: StateFlow<List<SecurityFinding>?> = _findings.asStateFlow()
    private var loadedFor: String? = null

    /** Asks once per project and revision (a change to the app is a new revision); a failed call leaves the line hidden. */
    fun load(projectId: String, revision: Int) {
        val key = "$projectId#$revision"
        if (loadedFor == key) return
        loadedFor = key
        _findings.value = null
        viewModelScope.launch {
            val result = runCatching { api.securityCheck(projectId) }.getOrNull()
            if (loadedFor == key) _findings.value = PublishSafety.findings(result)
        }
    }
}

/**
 * Shown with one-tap publish before the app is published: the link it will get (with a copy button), who can see it, and the
 * security findings of its current code. Information only: nothing here blocks publishing.
 */
@Composable
fun PublishInfo(link: String, projectId: String?, revision: Int = 0, modifier: Modifier = Modifier) {
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val copiedText = stringResource(R.string.app_keys_copied)
    Column(modifier = modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(link, color = VibePurple, fontSize = 13.sp, modifier = Modifier.weight(1f))
            IconButton(
                onClick = {
                    clipboard.setText(AnnotatedString(link))
                    // Android 13+ shows its own "copied" notice
                    if (android.os.Build.VERSION.SDK_INT < 33) android.widget.Toast.makeText(context, copiedText, android.widget.Toast.LENGTH_SHORT).show()
                },
                modifier = Modifier.size(32.dp)
            ) {
                Icon(Icons.Filled.ContentCopy, contentDescription = stringResource(R.string.copy), tint = TextSecondary, modifier = Modifier.size(16.dp))
            }
        }
        Text(stringResource(R.string.publish_visibility_link), color = TextSecondary, fontSize = 12.sp)
        if (projectId != null) {
            val vm: PublishInfoViewModel = hiltViewModel(key = "publish_info")
            LaunchedEffect(projectId, revision) { vm.load(projectId, revision) }
            val findings by vm.findings.collectAsState()
            findings?.let { list ->
                Spacer(Modifier.height(4.dp))
                if (list.isEmpty()) {
                    Text(stringResource(R.string.publish_security_none), color = TextSecondary, fontSize = 12.sp)
                } else {
                    list.forEach { f ->
                        Text("⚠ " + stringResource(PublishSafety.textRes(f)), color = VibeOrange, fontSize = 12.sp)
                    }
                }
            }
        }
    }
}
