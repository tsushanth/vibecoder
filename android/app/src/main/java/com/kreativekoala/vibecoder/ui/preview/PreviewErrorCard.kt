package com.kreativekoala.vibecoder.ui.preview

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.theme.*

/** Under the previewed app, never over it: what it threw, "Fix this", and a way to put the card away. */
@Composable
fun PreviewErrorCard(
    errors: List<String>,
    enabled: Boolean,
    onFix: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val first = errors.firstOrNull() ?: return
    Surface(modifier = modifier.fillMaxWidth(), color = DarkSurfaceVariant, shape = RoundedCornerShape(12.dp)) {
        Column(modifier = Modifier.padding(start = 12.dp, top = 4.dp, end = 4.dp, bottom = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.preview_error_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = TextPrimary,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f)
                )
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Default.Close, contentDescription = stringResource(R.string.preview_error_dismiss), tint = TextSecondary)
                }
            }
            Text(
                text = PreviewErrors.short(first) + if (errors.size > 1) " (+${errors.size - 1})" else "",
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = TextSecondary,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(end = 8.dp)
            )
            Button(
                onClick = onFix,
                enabled = enabled,
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                modifier = Modifier.align(Alignment.End).padding(top = 4.dp, end = 8.dp)
            ) {
                Text(stringResource(R.string.preview_error_fix), fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
