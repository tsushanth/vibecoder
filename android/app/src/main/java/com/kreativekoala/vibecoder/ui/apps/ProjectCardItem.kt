package com.kreativekoala.vibecoder.ui.apps

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Public
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.AppVisits
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.util.DateUtil

@Composable
fun ProjectCardItem(
    project: Project,
    onClick: () -> Unit,
    onDelete: () -> Unit,
    onRetry: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    visits: AppVisits? = null,
    /** Another option of an automatically answered build was picked (index into autoChoice.options). */
    onChangeChoice: ((Int) -> Unit)? = null
) {
    var showDeleteConfirm by remember { mutableStateOf(false) }
    var showChoices by remember { mutableStateOf(false) }
    val auto = project.autoChoice?.takeIf { onChangeChoice != null && it.label.isNotBlank() && (it.options?.size ?: 0) >= 2 }

    if (showChoices && auto != null) {
        AlertDialog(
            onDismissRequest = { showChoices = false },
            title = { Text(auto.question) },
            text = {
                Column {
                    auto.options.orEmpty().forEachIndexed { i, o ->
                        if (i != auto.chosen) {
                            TextButton(onClick = { showChoices = false; onChangeChoice?.invoke(i) }) {
                                Text(o.label, color = VibePurple)
                            }
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showChoices = false }) { Text(stringResource(R.string.cancel)) } },
            containerColor = DarkSurfaceVariant
        )
    }

    if (showDeleteConfirm) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            title = { Text(stringResource(R.string.project_card_delete_dialog_title)) },
            text = { Text(stringResource(R.string.project_card_delete_dialog_message, project.title)) },
            confirmButton = {
                TextButton(onClick = {
                    onDelete()
                    showDeleteConfirm = false
                }) {
                    Text(stringResource(R.string.delete_label), color = ErrorRed)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
            containerColor = DarkSurfaceVariant
        )
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant),
        border = BorderStroke(1.dp, DarkBorder)
    ) {
        Column {
            // Thumbnail
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(140.dp)
                    .clip(RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp)),
                contentAlignment = Alignment.Center
            ) {
                if (project.thumbnailUrl != null) {
                    AsyncImage(
                        model = project.thumbnailUrl,
                        contentDescription = project.title,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.linearGradient(
                                    colors = listOf(
                                        VibePurple.copy(alpha = 0.3f),
                                        VibeBlue.copy(alpha = 0.3f)
                                    )
                                )
                            ),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = project.title.take(2).uppercase(),
                            style = MaterialTheme.typography.headlineLarge,
                            color = TextPrimary.copy(alpha = 0.5f),
                            fontWeight = FontWeight.Bold
                        )
                    }
                }

                // Building overlay — prominent
                if (project.status == "building") {
                    Box(
                        modifier = Modifier.fillMaxSize().background(DarkBackground.copy(alpha = 0.85f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(36.dp),
                                color = VibePurple,
                                strokeWidth = 3.dp
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Text(
                                stringResource(R.string.project_card_building),
                                style = MaterialTheme.typography.titleSmall,
                                color = VibePurple,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                stringResource(R.string.project_card_takes_5_min),
                                style = MaterialTheme.typography.bodySmall,
                                color = TextTertiary
                            )
                        }
                    }
                }

                // Failed overlay
                if (project.status == "failed") {
                    Box(
                        modifier = Modifier.fillMaxSize().background(DarkBackground.copy(alpha = 0.88f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(
                                stringResource(R.string.build_chat_stage_failed),
                                style = MaterialTheme.typography.titleSmall,
                                color = ErrorRed,
                                fontWeight = FontWeight.Bold
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            if (onRetry != null) {
                                Button(
                                    onClick = onRetry,
                                    colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 6.dp)
                                ) {
                                    Text(stringResource(R.string.retry), style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                    }
                }

                // Live badge
                if (!project.publishedUrl.isNullOrBlank()) {
                    Surface(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(8.dp),
                        shape = RoundedCornerShape(8.dp),
                        color = VibeGreen.copy(alpha = 0.9f)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(TextPrimary)
                            )
                            Text(
                                stringResource(R.string.live),
                                style = MaterialTheme.typography.labelSmall,
                                color = TextPrimary,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }
            }

            // Info section
            Column(modifier = Modifier.padding(12.dp)) {
                if (auto != null) {
                    Text(
                        text = stringResource(R.string.auto_answer_notice, auto.label),
                        style = MaterialTheme.typography.bodySmall,
                        color = VibePurple,
                        modifier = Modifier.fillMaxWidth().clickable { showChoices = true }.padding(bottom = 8.dp)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = project.title,
                        style = MaterialTheme.typography.titleMedium,
                        color = TextPrimary,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )

                    IconButton(
                        onClick = { showDeleteConfirm = true },
                        modifier = Modifier.size(32.dp)
                    ) {
                        Icon(
                            Icons.Default.Delete,
                            contentDescription = stringResource(R.string.delete_label),
                            tint = TextTertiary,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }

                val weekVisits = visits?.last7Days
                if (weekVisits != null && !project.publishedUrl.isNullOrBlank()) {
                    Text(
                        text = stringResource(R.string.visits_card_week, weekVisits),
                        style = MaterialTheme.typography.bodyMedium,
                        color = VibePurple,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(bottom = 4.dp)
                    )
                }

                val visibility = cardVisibility(project.isPublic, project.publishedUrl, project.previewUrl)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = when (visibility) { CardVisibility.Public -> Icons.Default.Public; CardVisibility.Unlisted -> Icons.Default.Link; CardVisibility.Private -> Icons.Default.Lock },
                        contentDescription = null,
                        modifier = Modifier.size(14.dp),
                        tint = TextTertiary
                    )
                    Text(
                        text = stringResource(visibility.label),
                        style = MaterialTheme.typography.bodySmall,
                        color = TextTertiary
                    )

                    Text(
                        text = DateUtil.relativeTimeString(project.lastChangedAt()),
                        style = MaterialTheme.typography.bodySmall,
                        color = TextTertiary
                    )

                    if (project.viewCount > 0) {
                        Text(
                            text = stringResource(R.string.project_card_views, project.viewCount),
                            style = MaterialTheme.typography.bodySmall,
                            color = TextTertiary
                        )
                    }
                }
            }
        }
    }
}

/**
 * The visibility line on a My apps card. Listed on Explore is Public. Not listed but with an address (published or a preview,
 * both open to anyone who has the link) is Unlisted. Only an app with no address at all is Private.
 */
internal enum class CardVisibility(@androidx.annotation.StringRes val label: Int) {
    Public(R.string.public_label), Unlisted(R.string.unlisted_label), Private(R.string.private_label)
}

internal fun cardVisibility(isPublic: Boolean, publishedUrl: String?, previewUrl: String?): CardVisibility = when {
    isPublic -> CardVisibility.Public
    !publishedUrl.isNullOrBlank() || !previewUrl.isNullOrBlank() -> CardVisibility.Unlisted
    else -> CardVisibility.Private
}
