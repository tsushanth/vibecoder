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
import androidx.compose.material3.TextButton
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

/** One finding of GET api/projects/{id}/security-check, in the order the card shows them (within serious, then within warnings). */
enum class SecurityFinding(val wire: String) {
    PUBLIC_ADMIN("public_admin"),
    PAGE_PASSWORD("page_password"),
    SECRET_IN_CODE("secret_in_code"),
    ANYONE_CAN_DELETE("anyone_can_delete"),
    ANYONE_CAN_WRITE("anyone_can_write"),
    PAYMENT_FROM_URL("payment_from_url"),
    OPEN_GUEST_WRITES("open_guest_writes");

    companion object {
        fun fromWire(kind: String?): SecurityFinding? = entries.firstOrNull { it.wire == kind }
    }
}

/** One line of the security block: a serious finding is shown as a warning and may carry the words "Fix it" sends. */
data class SecurityLine(val finding: SecurityFinding, val serious: Boolean, val fixWords: String? = null)

/** What the security block shows: nothing yet, "the check could not run", or the result (an empty list is "No security findings"). */
sealed interface SecurityState {
    data object Loading : SecurityState
    data object Failed : SecurityState
    data class Done(val lines: List<SecurityLine>) : SecurityState
}

object PublishSafety {
    const val VIA_SECURITY_FIX = "security_fix"
    private const val MAX_FIX = 2000 // the server's change box limit

    /**
     * The lines of a completed check: null when there is no completed check (no answer, not checked), or when every finding is of a
     * kind this app does not know, so a newer scan is never shown as "No security findings". One line per kind (a kind found in several
     * files is one line); serious first. A server before scan v2 sends no severity: those count as serious, with no fix.
     */
    fun lines(response: SecurityCheckResponse?): List<SecurityLine>? {
        if (response == null || !response.checked) return null
        val raw = response.findings.orEmpty()
        val seen = LinkedHashMap<SecurityFinding, SecurityLine>()
        for (dto in raw) {
            val kind = SecurityFinding.fromWire(dto?.kind) ?: continue
            if (kind in seen) continue
            val serious = dto?.severity != "warning"
            val words = dto?.fix?.words?.trim().orEmpty()
            val fix = words.takeIf { serious && it.startsWith("Security fix:") && it.length <= MAX_FIX }
            seen[kind] = SecurityLine(kind, serious, fix)
        }
        if (raw.isNotEmpty() && seen.isEmpty()) return null
        return seen.values.sortedWith(compareBy<SecurityLine>({ if (it.serious) 0 else 1 }, { it.finding.ordinal }))
    }

    /** The kinds in card order, or null (kept for callers that only need the kinds). */
    fun findings(response: SecurityCheckResponse?): List<SecurityFinding>? = lines(response)?.map { it.finding }

    fun state(response: SecurityCheckResponse?): SecurityState = lines(response)?.let { SecurityState.Done(it) } ?: SecurityState.Failed

    fun textRes(finding: SecurityFinding): Int = when (finding) {
        SecurityFinding.PUBLIC_ADMIN -> R.string.publish_security_public_admin
        SecurityFinding.PAGE_PASSWORD -> R.string.publish_security_page_password
        SecurityFinding.SECRET_IN_CODE -> R.string.publish_security_secret_in_code
        SecurityFinding.ANYONE_CAN_DELETE -> R.string.publish_security_anyone_can_delete
        SecurityFinding.ANYONE_CAN_WRITE -> R.string.publish_security_anyone_can_write
        SecurityFinding.PAYMENT_FROM_URL -> R.string.publish_security_payment_from_url
        SecurityFinding.OPEN_GUEST_WRITES -> R.string.publish_security_open_guest_writes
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
    private val _state = MutableStateFlow<SecurityState>(SecurityState.Loading)
    val state: StateFlow<SecurityState> = _state.asStateFlow()
    private var loadedFor: String? = null

    /** Asks once per project and revision (a change to the app is a new revision); a failed call says the check could not run. */
    fun load(projectId: String, revision: Int) {
        val key = "$projectId#$revision"
        if (loadedFor == key) return
        loadedFor = key
        _state.value = SecurityState.Loading
        viewModelScope.launch {
            val result = runCatching { api.securityCheck(projectId) }.getOrNull()
            if (loadedFor == key) _state.value = PublishSafety.state(result)
        }
    }
}

/**
 * Shown with one-tap publish before the app is published: the link it will get (with a copy button), who can see it, and the
 * security findings of its current code. Information only: nothing here blocks publishing. A serious finding may have a one-tap
 * "Fix it" that runs a change; a check that could not run says so (it is never shown as "No security findings").
 */
@Composable
fun PublishInfo(
    link: String,
    projectId: String?,
    revision: Int = 0,
    modifier: Modifier = Modifier,
    /** "Fix it" on a serious finding: send these words as a normal change (via [PublishSafety.VIA_SECURITY_FIX]); null hides the button. */
    onSecurityFix: ((String) -> Unit)? = null,
) {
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
            val state by vm.state.collectAsState()
            when (val st = state) {
                SecurityState.Loading -> Unit
                SecurityState.Failed -> {
                    Spacer(Modifier.height(4.dp))
                    Text(stringResource(R.string.publish_security_failed), color = TextSecondary, fontSize = 12.sp)
                }
                is SecurityState.Done -> {
                    Spacer(Modifier.height(4.dp))
                    if (st.lines.isEmpty()) {
                        Text(stringResource(R.string.publish_security_none), color = TextSecondary, fontSize = 12.sp)
                    } else {
                        st.lines.forEach { line ->
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                                Text(
                                    (if (line.serious) "⚠ " else "ⓘ ") + stringResource(PublishSafety.textRes(line.finding)), // i18n-ok: symbols only
                                    color = if (line.serious) VibeOrange else TextSecondary, fontSize = 12.sp, modifier = Modifier.weight(1f)
                                )
                                val words = line.fixWords
                                if (words != null && onSecurityFix != null) {
                                    TextButton(onClick = { onSecurityFix(words) }) {
                                        Text(stringResource(R.string.publish_security_fix), color = VibePurple, fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
