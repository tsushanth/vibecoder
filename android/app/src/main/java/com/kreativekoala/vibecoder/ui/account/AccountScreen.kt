package com.kreativekoala.vibecoder.ui.account

import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.os.LocaleListCompat
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.components.SettingsRow
import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.util.AppLanguage
import com.kreativekoala.vibecoder.util.Monetization
import com.kreativekoala.vibecoder.util.PlayStoreLinks
import com.kreativekoala.crosspromokit.models.AppId

@Composable
fun AccountScreen(
    modifier: Modifier = Modifier,
    onSignOut: () -> Unit,
    onSubscriptionsClick: () -> Unit,
    viewModel: AccountViewModel = hiltViewModel()
) {
    val uiState by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    // Coming back from the paywall: show the server's view of the subscription (the first resume is the initial load).
    var firstResume by remember { mutableStateOf(true) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (firstResume) firstResume = false
        else viewModel.refreshSubscription(expectPaid = MainActivity.isPremiumUser(context))
    }
    var showSignOutDialog by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    var showLanguageDialog by remember { mutableStateOf(false) }

    // Exactly the languages that have a values-XX folder and an entry in res/xml/locales_config.xml.
    val supportedLanguages = listOf(
        "en", "es", "fr", "de", "ja", "zh-CN", "zh-TW", "zh-HK", "ko", "pt-BR", "it", "hi",
        "ar", "id", "ms", "nl", "pl", "ru", "th", "tl", "tr", "vi",
        "cs", "el", "fi", "hu", "ro", "sv", "uk",
        "he", "da", "nb", "bg", "hr", "sk", "sl", "sr", "lt", "lv", "ca", "bn", "ta", "te", "mr", "gu", "kn", "ml", "fa", "sw",
        "af", "az", "be", "bs", "et", "eu", "gl", "hy", "is", "ka", "kk", "mk", "mn", "ne", "pa", "si", "sq", "ur",
        "zu", "my", "km", "lo", "am", "ky", "uz",
    )

    val currentLocale = AppCompatDelegate.getApplicationLocales().toLanguageTags().ifEmpty { "en" }


    if (showLanguageDialog) {
        AlertDialog(
            onDismissRequest = { showLanguageDialog = false },
            title = { Text(stringResource(R.string.language_picker_title)) },
            text = {
                Column {
                    supportedLanguages.forEach { code ->
                        val isSelected = sameLanguage(currentLocale, code)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    if (!isSelected) com.kreativekoala.vibecoder.analytics.ScreenEvents.accountAction(com.kreativekoala.vibecoder.analytics.ScreenEvents.ACTION_LANGUAGE)
                                    AppCompatDelegate.setApplicationLocales(
                                        LocaleListCompat.forLanguageTags(code)
                                    )
                                    showLanguageDialog = false
                                }
                                .padding(vertical = 12.dp, horizontal = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            RadioButton(
                                selected = isSelected,
                                onClick = {
                                    if (!isSelected) com.kreativekoala.vibecoder.analytics.ScreenEvents.accountAction(com.kreativekoala.vibecoder.analytics.ScreenEvents.ACTION_LANGUAGE)
                                    AppCompatDelegate.setApplicationLocales(
                                        LocaleListCompat.forLanguageTags(code)
                                    )
                                    showLanguageDialog = false
                                },
                                colors = RadioButtonDefaults.colors(selectedColor = VibePurple)
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = languageEndonym(code),
                                color = if (isSelected) VibePurple else TextPrimary,
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showLanguageDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    // The account is gone and the session has ended: leave through the same exit as signing out.
    LaunchedEffect(uiState.deleteState) {
        if (uiState.deleteState is DeleteAccountState.Deleted) {
            showDeleteDialog = false
            // "Why are you leaving?": asked once, after the deletion has happened, so it never stands in its way. The dialog is drawn
            // at the root of the nav graph, so it stays up on the sign-in screen the person is sent to next.
            com.kreativekoala.vibecoder.lifecycle.RiskPrompts.onExit(context, com.kreativekoala.vibecoder.lifecycle.Moment.DELETE_ACCOUNT)
            onSignOut()
        }
    }

    if (showDeleteDialog) {
        val deleteState = uiState.deleteState
        val deleting = deleteState is DeleteAccountState.Deleting
        AlertDialog(
            onDismissRequest = {
                if (!deleting) {
                    showDeleteDialog = false
                    viewModel.dismissDeleteError()
                }
            },
            title = { Text(stringResource(R.string.account_dialog_delete_title)) },
            text = {
                Column {
                    Text(stringResource(R.string.account_dialog_delete_message))
                    if (deleteState is DeleteAccountState.Failed) {
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = stringResource(
                                if (deleteState.reason == DeleteFailure.SignInAgain) R.string.account_delete_sign_in_again
                                else R.string.account_delete_error
                            ),
                            color = ErrorRed,
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.deleteAccount() }, enabled = !deleting) {
                    if (deleting) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = ErrorRed)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(stringResource(R.string.account_deleting), color = ErrorRed)
                    } else {
                        Text(stringResource(R.string.account_delete_account), color = ErrorRed)
                    }
                }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        showDeleteDialog = false
                        viewModel.dismissDeleteError()
                    },
                    enabled = !deleting
                ) {
                    Text(stringResource(R.string.cancel))
                }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    if (showSignOutDialog) {
        AlertDialog(
            onDismissRequest = { showSignOutDialog = false },
            title = { Text(stringResource(R.string.account_dialog_sign_out_title)) },
            text = { Text(stringResource(R.string.account_dialog_sign_out_message)) },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.signOut()
                    showSignOutDialog = false
                    onSignOut()
                }) {
                    Text(stringResource(R.string.sign_out), color = ErrorRed)
                }
            },
            dismissButton = {
                TextButton(onClick = { showSignOutDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp)
    ) {
        Spacer(modifier = Modifier.height(8.dp))

        // Profile header
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // Avatar
            val avatarUrl = uiState.user?.avatarUrl
            if (avatarUrl != null) {
                AsyncImage(
                    model = avatarUrl,
                    contentDescription = stringResource(R.string.account_cd_profile_photo),
                    modifier = Modifier
                        .size(80.dp)
                        .clip(CircleShape),
                    contentScale = ContentScale.Crop
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(80.dp)
                        .clip(CircleShape)
                        .background(VibePurple.copy(alpha = 0.3f)),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = (uiState.user?.displayName?.take(1) ?: "?").uppercase(),
                        fontSize = 32.sp,
                        fontWeight = FontWeight.Bold,
                        color = VibePurple
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            Text(
                text = uiState.user?.displayName ?: stringResource(R.string.account_default_display_name),
                style = MaterialTheme.typography.titleLarge,
                color = TextPrimary,
                fontWeight = FontWeight.Bold
            )

            Text(
                text = uiState.user?.email ?: "",
                style = MaterialTheme.typography.bodyMedium,
                color = TextSecondary
            )

            if (!Monetization.ALL_FREE) {
                Spacer(modifier = Modifier.height(8.dp))

                // Subscription badge
                val tier = uiState.subscriptionStatus?.tier ?: uiState.user?.subscriptionTier ?: "free"
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = when (tier) {
                        "pro" -> VibePurple.copy(alpha = 0.2f)
                        "team" -> VibeBlue.copy(alpha = 0.2f)
                        else -> DarkSurfaceElevated
                    }
                ) {
                    Text(
                        text = tier.replaceFirstChar { it.uppercase() },
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                        style = MaterialTheme.typography.labelLarge,
                        color = when (tier) {
                            "pro" -> VibePurple
                            "team" -> VibeBlue
                            else -> TextSecondary
                        },
                        fontWeight = FontWeight.SemiBold
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(24.dp))

        // Upgrade button (for free users)
        if (!Monetization.ALL_FREE && (uiState.subscriptionStatus?.tier ?: "free") == "free") {
            Button(
                onClick = onSubscriptionsClick,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                contentPadding = PaddingValues(vertical = 16.dp)
            ) {
                Icon(Icons.Default.Star, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.upgrade_to_pro),
                    fontWeight = FontWeight.SemiBold
                )
            }

            Spacer(modifier = Modifier.height(24.dp))
        }

        // Usage stats
        Card(
            shape = RoundedCornerShape(12.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, DarkBorder),
            colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text(
                    text = stringResource(R.string.account_section_usage),
                    style = MaterialTheme.typography.titleMedium,
                    color = TextPrimary,
                    fontWeight = FontWeight.SemiBold
                )

                Spacer(modifier = Modifier.height(12.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    UsageStat(
                        label = stringResource(R.string.account_stat_projects),
                        value = "${uiState.user?.totalProjects ?: 0}"
                    )
                    todaysGenerationsText(uiState)?.let { text ->
                        UsageStat(
                            label = stringResource(R.string.account_stat_todays_gens),
                            value = text
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(24.dp))

        // Settings
        Text(
            text = stringResource(R.string.account_section_settings),
            style = MaterialTheme.typography.titleMedium,
            color = TextPrimary,
            fontWeight = FontWeight.SemiBold
        )

        Spacer(modifier = Modifier.height(8.dp))

        Card(
            shape = RoundedCornerShape(12.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, DarkBorder),
            colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
        ) {
            Column {
                if (!Monetization.ALL_FREE) {
                    SettingsRow(
                        icon = Icons.Default.CreditCard,
                        title = stringResource(R.string.account_settings_subscription),
                        onClick = { com.kreativekoala.vibecoder.analytics.ScreenEvents.accountAction(com.kreativekoala.vibecoder.analytics.ScreenEvents.ACTION_MANAGE_PLAN); onSubscriptionsClick() }
                    )
                    HorizontalDivider(color = DarkBorder)
                }
                SettingsRow(
                    icon = Icons.Default.Palette,
                    title = stringResource(R.string.account_settings_theme),
                    subtitle = stringResource(R.string.account_settings_theme_value),
                    onClick = { /* Dark only */ }
                )
                HorizontalDivider(color = DarkBorder)
                SettingsRow(
                    icon = Icons.Default.Language,
                    title = stringResource(R.string.account_settings_language),
                    subtitle = languageEndonym(supportedLanguages.firstOrNull { sameLanguage(currentLocale, it) } ?: "en"),
                    onClick = { showLanguageDialog = true }
                )
                HorizontalDivider(color = DarkBorder)
                // Idea notices: one switch for every app (the row stays out until the server has the setting)
                com.kreativekoala.vibecoder.ui.suggestions.SuggestionAccountSwitch()
                // Daily anonymous record + short questions after a problem: the row exists only while that feature is switched on
                com.kreativekoala.vibecoder.ui.lifecycle.LifecycleAccountSwitch()
                // Usage count: the Telegram row is on screen (once per app launch)
                LaunchedEffect(Unit) { com.kreativekoala.vibecoder.ui.telegram.PromoEvents.impression(com.kreativekoala.vibecoder.ui.telegram.PromoEvents.Surface.ACCOUNT_ROW) }
                SettingsRow(
                    icon = Icons.AutoMirrored.Filled.Send,
                    title = stringResource(R.string.telegram_settings_title),
                    subtitle = stringResource(R.string.telegram_settings_subtitle),
                    onClick = {
                        com.kreativekoala.vibecoder.analytics.ScreenEvents.accountAction(com.kreativekoala.vibecoder.analytics.ScreenEvents.ACTION_TELEGRAM)
                        com.kreativekoala.vibecoder.ui.telegram.TelegramBot.open(context, com.kreativekoala.vibecoder.ui.telegram.TelegramBot.PAYLOAD_SETTINGS)
                    }
                )
                HorizontalDivider(color = DarkBorder)
                // "What is not working for you?" (the exit question). While the question feature is switched off, email instead.
                SettingsRow(
                    icon = Icons.Default.Feedback,
                    title = stringResource(R.string.account_settings_feedback),
                    subtitle = stringResource(R.string.account_settings_feedback_subtitle),
                    onClick = {
                        com.kreativekoala.vibecoder.analytics.ScreenEvents.accountAction(com.kreativekoala.vibecoder.analytics.ScreenEvents.ACTION_FEEDBACK)
                        if (!com.kreativekoala.vibecoder.lifecycle.RiskPrompts.onExit(context, com.kreativekoala.vibecoder.lifecycle.Moment.SETTINGS_FEEDBACK)) {
                            openFeedbackEmail(context)
                        }
                    }
                )
                HorizontalDivider(color = DarkBorder)
                SettingsRow(
                    icon = Icons.Default.Star,
                    title = stringResource(R.string.account_settings_rate),
                    onClick = { com.kreativekoala.vibecoder.analytics.ScreenEvents.accountAction(com.kreativekoala.vibecoder.analytics.ScreenEvents.ACTION_RATE); PlayStoreLinks.openListing(context); com.kreativekoala.vibecoder.lifecycle.RatingCounters.count(com.kreativekoala.vibecoder.util.RatingFallback.TRIGGER_SETTINGS, "answered") }
                )
                HorizontalDivider(color = DarkBorder)
                SettingsRow(
                    icon = Icons.Default.Info,
                    title = stringResource(R.string.account_settings_about),
                    subtitle = stringResource(R.string.account_settings_version, BuildConfig.VERSION_NAME),
                    onClick = {}
                )
            }
        }

        Spacer(modifier = Modifier.height(24.dp))

        // Sign out
        OutlinedButton(
            onClick = { showSignOutDialog = true },
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = ErrorRed),
            contentPadding = PaddingValues(vertical = 16.dp)
        ) {
            Icon(
                Icons.AutoMirrored.Filled.ExitToApp,
                contentDescription = null,
                tint = ErrorRed
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(stringResource(R.string.sign_out), fontWeight = FontWeight.SemiBold)
        }

        // Account deletion (Google Play requires an in-app path). Kept quiet: it sits under Sign out and always asks first.
        TextButton(
            onClick = { showDeleteDialog = true },
            modifier = Modifier.fillMaxWidth()
        ) {
            Icon(Icons.Default.DeleteForever, contentDescription = null, tint = ErrorRed)
            Spacer(modifier = Modifier.width(8.dp))
            Text(stringResource(R.string.account_delete_account), color = ErrorRed)
        }

        MoreFromUsSection(currentApp = AppId.VIBEBUILD)

        Spacer(modifier = Modifier.height(32.dp))
    }
}

@Composable
private fun UsageStat(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = value,
            style = MaterialTheme.typography.titleLarge,
            color = TextPrimary,
            fontWeight = FontWeight.Bold
        )
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = TextTertiary
        )
    }
}

/**
 * The "Today's Gens" figure, or null when it should not be shown. While the app is all free there is no daily cap to show against,
 * so the stat is hidden. Otherwise it is "N/limit" with the limit from the server's subscription status (never a hard-coded
 * number: the server's free limit has changed over time), "N" for paid or unlimited plans, and "N" when the server sent no limit.
 */
internal fun todaysGenerationsText(uiState: AccountUiState, allFree: Boolean = Monetization.ALL_FREE): String? {
    if (allFree) return null
    val limit = uiState.subscriptionStatus?.limits
    val paidTier = (uiState.subscriptionStatus?.tier ?: uiState.user?.subscriptionTier ?: "free") != "free"
    val used = uiState.user?.dailyGenerationCount ?: 0
    val cap = limit?.dailyGenerations
    return if (paidTier || limit?.unlimited == true || cap == null) "$used" else "$used/$cap"
}

/** A language's own name ("Español", "العربية", "हिन्दी"), so people find their language whatever the app is currently showing. */
private fun languageEndonym(code: String): String {
    when (code) { // the three Chinese variants need the script and region in the name; the platform name is just "中文"
        "zh-CN" -> return "简体中文"
        "zh-TW" -> return "繁體中文（台灣）"
        "zh-HK" -> return "繁體中文（香港）"
    }
    val locale = java.util.Locale.forLanguageTag(code)
    return locale.getDisplayLanguage(locale).replaceFirstChar { it.titlecase(locale) }
}

/** True when the language tags [a] (first one of a list) and [b] are the same shipped language; zh-CN, zh-TW and zh-HK are three different ones. */
private fun sameLanguage(a: String, b: String): Boolean {
    val x = AppLanguage.tagFor(java.util.Locale.forLanguageTag(a.substringBefore(',')))
    if (x != null) return x == AppLanguage.tagFor(java.util.Locale.forLanguageTag(b))
    // Wave-1 languages (he, da, nb, ...) are UI-only: AppLanguage does not know them, so compare the base language ("iw" is "he", "no" is "nb").
    fun base(tag: String) = when (val l = java.util.Locale.forLanguageTag(tag).language) { "iw" -> "he"; "no" -> "nb"; else -> l }
    return base(b) in UI_ONLY_LANGUAGES && base(a.substringBefore(',')) == base(b)
}

private val UI_ONLY_LANGUAGES = setOf("he", "da", "nb", "bg", "hr", "sk", "sl", "sr", "lt", "lv", "ca", "bn", "ta", "te", "mr", "gu", "kn", "ml", "fa", "sw",
    "af", "az", "be", "bs", "et", "eu", "gl", "hy", "is", "ka", "kk", "mk", "mn", "ne", "pa", "si", "sq", "ur",
    "zu", "my", "km", "lo", "am", "ky", "uz")

/** Fallback for the Send feedback row when the question cannot be shown: a mail to support (nothing happens if no mail app). */
private fun openFeedbackEmail(context: android.content.Context) {
    val intent = android.content.Intent(android.content.Intent.ACTION_SENDTO, android.net.Uri.parse("mailto:support@kreativekoala.llc"))
        .putExtra(android.content.Intent.EXTRA_SUBJECT, context.getString(R.string.app_name))
        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    try { context.startActivity(intent) } catch (_: android.content.ActivityNotFoundException) {}
}
