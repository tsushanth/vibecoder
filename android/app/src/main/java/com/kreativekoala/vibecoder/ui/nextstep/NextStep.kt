package com.kreativekoala.vibecoder.ui.nextstep

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.NextStepEventRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.ui.browse.ProjectCategory
import com.kreativekoala.vibecoder.ui.theme.DarkBorder
import com.kreativekoala.vibecoder.ui.theme.DarkSurfaceVariant
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.TextSecondary
import com.kreativekoala.vibecoder.ui.theme.VibeGreen
import com.kreativekoala.vibecoder.ui.theme.VibePurple
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap
import kotlin.random.Random

/**
 * The next step after a first build: publish it (one tap, a link to share), then tweak it (three ideas for what was built).
 * Docs and the queries that read the effect: docs/first-build-next-step.md.
 */
object NextStep {
    /** Values of the `via` field the server accepts (lib/appEvents.js NEXT_STEP_VIA). */
    const val VIA_NEXT_STEP = "next_step"
    const val VIA_REMINDER = "reminder"
    const val VIA_SUGGESTION = "suggestion"
    const val VIA_MANUAL = "manual"

    /** How long a finished, unpublished app sits before the card points at Publish again. */
    const val NUDGE_AFTER_MS = 45_000L

    /** The name the server stores for a category (never anything about the app itself). */
    fun wire(category: ProjectCategory): String = when (category) {
        ProjectCategory.GAMES -> "games" // i18n-ok: wire value
        ProjectCategory.TRACKERS -> "trackers" // i18n-ok: wire value
        ProjectCategory.SITES -> "sites" // i18n-ok: wire value
        else -> "tools" // i18n-ok: wire value
    }

    /** Three tweak ideas chosen for the kind of app (the same keyword classifier as the Browse filters). */
    fun tweakIdeas(category: ProjectCategory): List<Int> = when (category) {
        ProjectCategory.GAMES -> listOf(R.string.next_step_tweak_games_1, R.string.next_step_tweak_games_2, R.string.next_step_tweak_games_3)
        ProjectCategory.TRACKERS -> listOf(R.string.next_step_tweak_trackers_1, R.string.next_step_tweak_trackers_2, R.string.next_step_tweak_trackers_3)
        ProjectCategory.SITES -> listOf(R.string.next_step_tweak_sites_1, R.string.next_step_tweak_sites_2, R.string.next_step_tweak_sites_3)
        else -> listOf(R.string.next_step_tweak_tools_1, R.string.next_step_tweak_tools_2, R.string.next_step_tweak_tools_3)
    }
}

/** A web address name for one-tap publishing: the app's own words in ASCII plus a short random tail, so it is almost never taken. */
object NextStepSubdomain {
    private const val TAIL_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
    private const val MAX_SLUG = 24

    /** Lowercase ASCII letters and digits of [text], words joined by one hyphen, at most 24 characters, no hyphen at either end. */
    fun slug(text: String): String {
        val words = Regex("[a-z0-9]+").findAll(text.lowercase()).map { it.value }.take(4).toList()
        return words.joinToString("-").take(MAX_SLUG).trim('-')
    }

    /** Always 3 to 29 characters of a-z, 0-9 and hyphens, starting and ending with a letter or digit (what the server accepts). */
    fun candidate(text: String, random: Random = Random.Default): String {
        val base = slug(text).ifEmpty { "app" }
        val tail = (1..4).map { TAIL_ALPHABET[random.nextInt(TAIL_ALPHABET.length)] }.joinToString("")
        return "$base-$tail"
    }
}

/** When the in-app reminder to tweak the first app is due: the day after, once, and only while nothing was tweaked. */
object TweakReminderPolicy {
    const val MIN_AGE_MS = 20L * 60 * 60 * 1000
    const val MAX_AGE_MS = 14L * 24 * 60 * 60 * 1000

    fun due(firstBuildAtMs: Long, tweaked: Boolean, done: Boolean, nowMs: Long): Boolean {
        if (firstBuildAtMs <= 0L || tweaked || done) return false
        val age = nowMs - firstBuildAtMs
        return age in MIN_AGE_MS..MAX_AGE_MS
    }
}

/** What this install remembers for the reminder. Only an app built after this release is ever recorded, so earlier builders are not nudged. */
object NextStepPrefs {
    private const val PREFS = "app_prefs"
    private const val KEY_FIRST_AT = "next_step_first_build_at"
    private const val KEY_FIRST_PROJECT = "next_step_first_build_project"
    private const val KEY_TWEAKED = "next_step_tweaked"
    private const val KEY_REMINDER_DONE = "next_step_reminder_done"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Remembers the first build of a person who has just one app. A second call keeps the first. */
    fun recordFirstBuild(context: Context, projectId: String, nowMs: Long = System.currentTimeMillis()) {
        val p = prefs(context)
        if (p.getLong(KEY_FIRST_AT, 0L) > 0L) return
        p.edit().putLong(KEY_FIRST_AT, nowMs).putString(KEY_FIRST_PROJECT, projectId).apply()
    }

    fun isTweaked(context: Context): Boolean = prefs(context).getBoolean(KEY_TWEAKED, false)

    fun markTweaked(context: Context) = prefs(context).edit().putBoolean(KEY_TWEAKED, true).apply()

    fun markReminderDone(context: Context) = prefs(context).edit().putBoolean(KEY_REMINDER_DONE, true).apply()

    /** The project to remind about, or null when no reminder is due. */
    fun dueReminderProject(context: Context, nowMs: Long = System.currentTimeMillis()): String? {
        val p = prefs(context)
        val due = TweakReminderPolicy.due(p.getLong(KEY_FIRST_AT, 0L), p.getBoolean(KEY_TWEAKED, false), p.getBoolean(KEY_REMINDER_DONE, false), nowMs)
        return if (due) p.getString(KEY_FIRST_PROJECT, null) else null
    }
}

/**
 * Counts for the next-step card (shown and tapped) and the reminder. One small event to our own API (POST api/events/next-step): the
 * action, where it happened (`via`), the kind of app and which idea was tapped. Never any text or name. Fire and forget; any failure is silent.
 * A "shown" event is sent once per key per app launch (a project id), not on every recomposition.
 */
object NextStepEvents {
    private val seen = ConcurrentHashMap.newKeySet<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var api: VibeBuildApi? = null

    /** Called once from Application.onCreate. Until then every call is a no-op. */
    fun init(api: VibeBuildApi) { this.api = api }

    fun publishShown(category: ProjectCategory, key: String, via: String = NextStep.VIA_NEXT_STEP) {
        if (seen.add("publish_shown:$key:$via")) send("publish_shown", via, category, null)
    }

    fun publishTapped(category: ProjectCategory, via: String = NextStep.VIA_NEXT_STEP) = send("publish_tapped", via, category, null)

    fun tweakShown(category: ProjectCategory?, key: String, via: String = NextStep.VIA_NEXT_STEP) {
        if (seen.add("tweak_shown:$key:$via")) send("tweak_shown", via, category, null)
    }

    fun tweakTapped(category: ProjectCategory?, slot: Int?, via: String = NextStep.VIA_NEXT_STEP) = send("tweak_tapped", via, category, slot)

    /** The person was shown an error their app threw in the preview. A count only (POST api/events/preview-error), never the error. */
    fun previewErrorShown(key: String) {
        if (!seen.add("preview_error:$key")) return
        val client = api ?: return
        scope.launch {
            try {
                client.previewErrorShown()
            } catch (e: Exception) {
                // analytics only
            }
        }
    }

    /** The export download link was opened in the browser. A count only (POST api/events/export-opened). */
    fun exportOpened() {
        val client = api ?: return
        scope.launch {
            try {
                client.exportOpened()
            } catch (e: Exception) {
                // analytics only
            }
        }
    }

    private fun send(action: String, via: String, category: ProjectCategory?, slot: Int?) {
        val client = api ?: return
        scope.launch {
            try {
                client.nextStepEvent(NextStepEventRequest(action = action, via = via, category = category?.let { NextStep.wire(it) }, slot = slot))
            } catch (e: Exception) {
                // analytics only: never surfaces to the person, never retried
            }
        }
    }
}

/**
 * The card under a finished build. Step 1: Publish it (one tap to a link, then the link with Share). Step 2: Tweak it (three ideas
 * for this kind of app; a tap puts the idea in the change box, nothing is sent until the person sends it).
 * [nudge] is true when the app has been finished for a while and is still not published: the card says so.
 */
@Composable
fun NextStepCard(
    category: ProjectCategory,
    eventKey: String,
    publishedUrl: String?,
    isPublishing: Boolean,
    nudge: Boolean,
    onPublish: () -> Unit,
    onIdea: (slot: Int, text: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    LaunchedEffect(eventKey, publishedUrl == null) {
        if (publishedUrl == null) NextStepEvents.publishShown(category, eventKey)
    }
    LaunchedEffect(eventKey) { NextStepEvents.tweakShown(category, eventKey) }

    androidx.compose.material3.Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, if (nudge && publishedUrl == null) VibePurple else DarkBorder),
        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
    ) {
        Column(Modifier.padding(14.dp)) {
            if (publishedUrl == null) {
                Text(stringResource(R.string.next_step_publish_title), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.height(4.dp))
                Text(
                    if (nudge) stringResource(R.string.next_step_nudge) else stringResource(R.string.next_step_publish_body),
                    color = if (nudge) TextPrimary else TextSecondary, fontSize = 13.sp
                )
                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = onPublish,
                    enabled = !isPublishing,
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
                ) {
                    if (isPublishing) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), color = TextPrimary, strokeWidth = 2.dp)
                        Spacer(Modifier.padding(horizontal = 6.dp))
                        Text(stringResource(R.string.next_step_publishing))
                    } else {
                        Text(stringResource(R.string.next_step_publish_button))
                    }
                }
            } else {
                Text(stringResource(R.string.next_step_live_title), color = VibeGreen, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.height(4.dp))
                Text(publishedUrl, color = VibePurple, fontSize = 13.sp)
                Spacer(Modifier.height(10.dp))
                val shareText = stringResource(R.string.publish_sheet_share_text, publishedUrl)
                val shareLabel = stringResource(R.string.share)
                OutlinedButton(
                    onClick = {
                        val intent = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, shareText) }
                        context.startActivity(Intent.createChooser(intent, shareLabel))
                    },
                    modifier = Modifier.fillMaxWidth(),
                    border = BorderStroke(1.dp, VibePurple)
                ) { Text(stringResource(R.string.publish_sheet_share), color = VibePurple) }
            }

            Spacer(Modifier.height(14.dp))
            TweakIdeas(category = category, onIdea = onIdea)
        }
    }
}

/** The "Tweak it" part: a title, one line, and three ideas for this kind of app. */
@Composable
fun TweakIdeas(category: ProjectCategory, onIdea: (slot: Int, text: String) -> Unit, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth()) {
        Text(stringResource(R.string.next_step_tweak_title), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
        Spacer(Modifier.height(4.dp))
        Text(stringResource(R.string.next_step_tweak_body), color = TextSecondary, fontSize = 13.sp)
        Spacer(Modifier.height(8.dp))
        // Resolved here so each chip's text is the same string that is put in the change box.
        val ideas = NextStep.tweakIdeas(category).map { stringResource(it) }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            ideas.forEachIndexed { slot, text ->
                OutlinedButton(
                    onClick = { onIdea(slot, text) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, DarkBorder)
                ) { Text(text, color = TextPrimary, fontSize = 13.sp) }
            }
        }
    }
}
