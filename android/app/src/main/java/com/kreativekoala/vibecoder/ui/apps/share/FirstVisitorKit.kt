package com.kreativekoala.vibecoder.ui.apps.share

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.AppVisits
import com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * First-visitor kit on a published app: a QR code of the public address, WhatsApp and Telegram share buttons and, when
 * [showVisits] is set, a "no visits yet" line while the counter is at zero (the counts themselves are shown by the caller).
 * The link and its copy button already sit above this on every surface that uses it.
 */
@Composable
fun FirstVisitorKit(url: String, visits: AppVisits?, modifier: Modifier = Modifier, showVisits: Boolean = true) {
    val link = remember(url) { ShareLinks.shareable(url) } ?: return
    val context = LocalContext.current
    val qrLink = remember(link) { ShareLinks.withSource(link, ShareLinks.SRC_QR) ?: link }
    val qr = remember(qrLink) { runCatching { qrBitmap(ShareLinks.qrModules(qrLink)) }.getOrNull() }
    val waText = stringResource(R.string.project_detail_share_text, ShareLinks.withSource(link, ShareLinks.SRC_WHATSAPP) ?: link)
    val tgText = stringResource(R.string.share_kit_message)
    val qrDesc = stringResource(R.string.share_kit_qr_desc, link)
    LaunchedEffect(link) { if (qr != null) FirebaseAnalyticsHelper.logShareChannel("qr_shown") }

    fun open(target: String, channel: String) {
        // no browser or app can take the link: a message instead of nothing
        if (com.kreativekoala.vibecoder.util.TapFeedback.open(context, Intent(Intent.ACTION_VIEW, Uri.parse(target)), "share_kit_$channel")) {
            FirebaseAnalyticsHelper.logShareChannel(channel)
        }
    }

    Column(modifier = modifier.fillMaxWidth()) {
        Text(stringResource(R.string.share_kit_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(2.dp))
        Text(stringResource(R.string.share_kit_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        if (showVisits && visits?.total == 0) {
            Spacer(Modifier.height(6.dp))
            Text(stringResource(R.string.share_kit_no_visits), style = MaterialTheme.typography.bodySmall, color = TextPrimary)
        }
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (qr != null) {
                // dark on white in every theme: phone cameras read light-on-dark codes badly
                Image(
                    bitmap = qr,
                    contentDescription = null,
                    filterQuality = FilterQuality.None,
                    modifier = Modifier
                        .size(132.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color.White)
                        .semantics { contentDescription = qrDesc }
                )
                Spacer(Modifier.width(12.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.share_kit_qr_hint), style = MaterialTheme.typography.bodySmall, color = TextTertiary)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { open(ShareLinks.whatsapp(waText), "whatsapp") }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)) {
                    Text(stringResource(R.string.share_kit_whatsapp), color = VibePurple, maxLines = 1)
                }
                Spacer(Modifier.height(6.dp))
                OutlinedButton(onClick = { open(ShareLinks.telegram(ShareLinks.withSource(link, ShareLinks.SRC_TELEGRAM) ?: link, tgText), "telegram") }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)) {
                    Text(stringResource(R.string.share_kit_telegram), color = VibePurple, maxLines = 1)
                }
            }
        }
    }
}

private fun qrBitmap(modules: Array<BooleanArray>): androidx.compose.ui.graphics.ImageBitmap {
    val h = modules.size
    val w = modules.firstOrNull()?.size ?: 0
    val pixels = IntArray(w * h) { i -> if (modules[i / w][i % w]) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
    return Bitmap.createBitmap(pixels, w, h, Bitmap.Config.ARGB_8888).asImageBitmap()
}
