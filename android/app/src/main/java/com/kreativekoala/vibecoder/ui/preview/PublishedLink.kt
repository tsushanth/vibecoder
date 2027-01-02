package com.kreativekoala.vibecoder.ui.preview

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.theme.VibePurple

/**
 * The published address on the "Your app is live!" sheet. It looks like a link, so a tap opens it (the 2.8.24 release check found
 * the tap did nothing; owner rule: a tap never silently does nothing). [onOpen] goes through TapFeedback.openUrl, which says
 * "No app on this phone can open this link..." when no browser can.
 */
@Composable
fun PublishedLink(url: String, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    Text(
        text = url,
        style = MaterialTheme.typography.bodyMedium,
        color = VibePurple,
        textDecoration = TextDecoration.Underline,
        textAlign = TextAlign.Center,
        modifier = modifier
            .clickable(onClickLabel = stringResource(R.string.publish_sheet_open_browser), role = Role.Button, onClick = onOpen)
            .padding(vertical = 6.dp, horizontal = 4.dp)
    )
}
