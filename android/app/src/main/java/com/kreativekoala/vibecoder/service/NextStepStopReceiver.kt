package com.kreativekoala.vibecoder.service

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.SuggestionRepository
import com.kreativekoala.vibecoder.data.repository.SuggestionStop
import com.kreativekoala.vibecoder.util.NotificationHelper
import com.kreativekoala.vibecoder.util.PushOpen
import com.kreativekoala.vibecoder.util.appString
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The "Stop for this app" and "Stop all" buttons on an idea notice. The notice's own signed token is the only credential, as in the email link. */
@AndroidEntryPoint
class NextStepStopReceiver : BroadcastReceiver() {
    @Inject lateinit var suggestions: SuggestionRepository

    override fun onReceive(context: Context, intent: Intent) {
        val what = runCatching { SuggestionStop.valueOf(intent.getStringExtra(EXTRA_SCOPE) ?: "") }.getOrNull() ?: return
        val token = intent.getStringExtra(EXTRA_TOKEN) ?: return
        val projectId = intent.getStringExtra(PushOpen.EXTRA_PROJECT_ID)
        val pending = goAsync()
        val app = context.applicationContext
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val ok = suggestions.stop(what, token)
                // Done: the notice goes. Not done: it stays so the person can press again, and says so.
                if (ok && projectId != null) app.getSystemService(NotificationManager::class.java).cancel(NotificationHelper.tagFor(projectId), 0)
                val text = when {
                    !ok -> app.appString(R.string.nsug_save_failed)
                    what == SuggestionStop.ALL -> app.appString(R.string.nsug_stopped_all)
                    else -> app.appString(R.string.nsug_stopped_app)
                }
                Handler(Looper.getMainLooper()).post { Toast.makeText(app, text, Toast.LENGTH_SHORT).show() }
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val EXTRA_SCOPE = "scope"
        const val EXTRA_TOKEN = "stopToken"
    }
}
