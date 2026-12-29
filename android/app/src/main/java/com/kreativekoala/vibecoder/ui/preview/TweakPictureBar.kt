package com.kreativekoala.vibecoder.ui.preview

import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.create.ReferenceThumbnail
import com.kreativekoala.vibecoder.ui.theme.*
import com.kreativekoala.vibecoder.util.TweakPicture

/** Opens the picker; the picture waits in [TweakPicture] for the next change. Returns the button's click action and the last problem. */
@Composable
fun rememberTweakPicturePicker(onProblem: (TweakPicture.Problem?) -> Unit): () -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        try {
            val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            val problem = if (bytes == null) TweakPicture.Problem.TYPE else TweakPicture.problem(bytes)
            onProblem(problem)
            if (problem == null && bytes != null) TweakPicture.set(Base64.encodeToString(bytes, Base64.NO_WRAP))
        } catch (_: Exception) { onProblem(TweakPicture.Problem.TYPE) } catch (_: OutOfMemoryError) { onProblem(TweakPicture.Problem.SIZE) }
    }
    return { com.kreativekoala.vibecoder.util.TapFeedback.launchPicker(context, "tweak_picture") { launcher.launch("image/*") } }
}

@Composable
fun TweakPictureButton(enabled: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(40.dp)) {
        Icon(Icons.Default.AddPhotoAlternate, contentDescription = stringResource(R.string.tweak_picture_attach), tint = TextSecondary)
    }
}

/** The chosen picture (or why it could not be used), above the change box. */
@Composable
fun TweakPictureRow(problem: TweakPicture.Problem?, onDismissProblem: () -> Unit) {
    val pending by TweakPicture.pending.collectAsState()
    val picture = pending
    if (picture == null && problem == null) return
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (picture != null) {
            val px = with(LocalDensity.current) { 48.dp.roundToPx() }
            val thumb = remember(picture, px) { ReferenceThumbnail.decode(picture, px) }
            if (thumb != null) Image(thumb, contentDescription = stringResource(R.string.tweak_picture_attached), contentScale = ContentScale.Crop, modifier = Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)))
            Spacer(Modifier.width(10.dp))
            Text(stringResource(R.string.tweak_picture_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary, modifier = Modifier.weight(1f))
            TextButton(onClick = { TweakPicture.clear() }) { Text(stringResource(R.string.tweak_picture_remove), color = TextSecondary) }
        } else if (problem != null) {
            Text(
                stringResource(if (problem == TweakPicture.Problem.SIZE) R.string.tweak_picture_error_size else R.string.tweak_picture_error_type),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error, modifier = Modifier.weight(1f)
            )
            TextButton(onClick = onDismissProblem) { Text(stringResource(R.string.tweak_picture_ok), color = TextSecondary) }
        }
    }
}
