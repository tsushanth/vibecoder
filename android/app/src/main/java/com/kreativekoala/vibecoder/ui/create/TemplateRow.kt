package com.kreativekoala.vibecoder.ui.create

import com.kreativekoala.vibecoder.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.data.model.Template
import com.kreativekoala.vibecoder.ui.theme.DarkBorder
import com.kreativekoala.vibecoder.ui.theme.DarkSurfaceElevated
import com.kreativekoala.vibecoder.ui.theme.DarkSurfaceVariant
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.VibePurple

/**
 * Horizontal scrolling row of template cards. Each card is a single tap to
 * fill the user's prompt with the template's description. Visually heavier
 * than [SuggestionChips] because templates carry richer metadata (creator,
 * difficulty, category).
 */
@Composable
fun TemplateRow(
    templates: List<Template>,
    onTemplateClick: (Template) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        Text(
            text = stringResource(R.string.templates_row_title),
            style = MaterialTheme.typography.bodySmall,
            color = TextPrimary.copy(alpha = 0.6f),
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp)
        )

        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            contentPadding = PaddingValues(horizontal = 4.dp),
        ) {
            items(templates) { template ->
                TemplateCard(template = template, onClick = { onTemplateClick(template) })
            }
        }
    }
}

@Composable
private fun TemplateCard(template: Template, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(12.dp),
        color = DarkSurfaceVariant,
        border = androidx.compose.foundation.BorderStroke(1.dp, DarkBorder),
        modifier = Modifier
            .width(220.dp)
            // min, not fixed: a fixed 120dp clipped the card contents when a badge or the
            // title wrapped, or when the user's font size is larger than default.
            .heightIn(min = 120.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Badge(text = difficultyLabel(template.difficulty), color = colorFor(template.difficulty), modifier = Modifier.weight(1f, fill = false))
                Badge(text = categoryLabel(template.category), color = DarkSurfaceElevated, modifier = Modifier.weight(1f, fill = false))
            }
            Spacer(Modifier.height(10.dp))
            Column {
                Text(
                    text = template.title,
                    style = MaterialTheme.typography.titleSmall,
                    color = TextPrimary,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = stringResource(R.string.template_by, template.creator),
                    style = MaterialTheme.typography.labelSmall,
                    color = TextPrimary.copy(alpha = 0.55f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun Badge(text: String, color: Color, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(color)
            .padding(horizontal = 8.dp, vertical = 3.dp),
    ) {
        Text(
            text = text.uppercase(),
            style = MaterialTheme.typography.labelSmall,
            color = TextPrimary,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** The catalog stores English values; show them in the app language (unknown values are shown as they are). */
@Composable
private fun difficultyLabel(value: String): String = when (value.lowercase()) {
    "beginner" -> stringResource(R.string.template_difficulty_beginner)
    "intermediate" -> stringResource(R.string.template_difficulty_intermediate)
    "advanced" -> stringResource(R.string.template_difficulty_advanced)
    else -> value
}

@Composable
private fun categoryLabel(value: String): String = when (value.lowercase()) {
    "finance" -> stringResource(R.string.template_category_finance)
    "forms & input" -> stringResource(R.string.template_category_forms_input)
    "games & canvas" -> stringResource(R.string.template_category_games_canvas)
    "layouts" -> stringResource(R.string.template_category_layouts)
    "mobile uis" -> stringResource(R.string.template_category_mobile_uis)
    "productivity" -> stringResource(R.string.template_category_productivity)
    "visual / animation" -> stringResource(R.string.template_category_visual_animation)
    else -> value
}

private fun colorFor(difficulty: String): Color = when (difficulty.lowercase()) {
    "beginner" -> Color(0xFF45B97A).copy(alpha = 0.7f)
    "intermediate" -> VibePurple.copy(alpha = 0.7f)
    else -> Color(0xFFE08746).copy(alpha = 0.7f)
}
