package com.kreativekoala.vibecoder.util

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.speech.RecognizerIntent
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import java.util.Locale

class SpeechRecognizerHelper(
    private val prompt: String,
    private val onResult: (String) -> Unit
) {
    fun createIntent(): Intent {
        return Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(
                RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
            )
            // The recognizer reads a language tag String; a Locale object is ignored.
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
        }
    }

    fun handleResult(resultCode: Int, data: Intent?) {
        if (resultCode == Activity.RESULT_OK) {
            val results = data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            val spokenText = results?.firstOrNull()
            if (!spokenText.isNullOrBlank()) {
                onResult(spokenText)
            }
        }
    }
}

@Composable
fun rememberSpeechRecognizer(
    onResult: (String) -> Unit
): Pair<SpeechRecognizerHelper, () -> Unit> {
    val prompt = androidx.compose.ui.res.stringResource(com.kreativekoala.vibecoder.R.string.stt_prompt)
    val unavailable = androidx.compose.ui.res.stringResource(com.kreativekoala.vibecoder.R.string.stt_unavailable)
    val context = LocalContext.current
    // The helper is remembered, so always call the latest callback (it may read state that has changed since).
    val currentOnResult by rememberUpdatedState(onResult)
    val helper = remember(prompt) { SpeechRecognizerHelper(prompt) { currentOnResult(it) } }

    val launcher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        helper.handleResult(result.resultCode, result.data)
    }

    val launch = remember(launcher, helper, unavailable, context) {
        {
            try {
                launcher.launch(helper.createIntent())
            } catch (e: ActivityNotFoundException) {
                // Some devices ship no speech recognition app.
                Toast.makeText(context, unavailable, Toast.LENGTH_SHORT).show()
            }
        }
    }

    return helper to launch
}
