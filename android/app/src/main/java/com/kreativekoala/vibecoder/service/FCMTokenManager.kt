package com.kreativekoala.vibecoder.service

import android.content.Context
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.kreativekoala.vibecoder.data.local.UserPreferences
import com.kreativekoala.vibecoder.data.model.PushTokenRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class FCMTokenManager @Inject constructor(
    private val api: VibeBuildApi,
    private val userPreferences: UserPreferences,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var upload: Job? = null

    private val prefs by lazy { context.getSharedPreferences("vibebuild_push_token", Context.MODE_PRIVATE) }

    private fun notificationsEnabled() = NotificationManagerCompat.from(context).areNotificationsEnabled()

    private val uploader = PushTokenUploader(send = { userId, token ->
        val enabled = notificationsEnabled()
        api.registerPushToken(PushTokenRequest(userId = userId, token = token, notificationsEnabled = enabled))
        prefs.edit().putInt(KEY_SENT_ENABLED, if (enabled) 1 else 0).apply()
    })

    fun registerTokenForUser(userId: String) = fetchAndUpload(userId, retriesLeft = 2)

    // Play services can fail to hand out a token for a while after boot or an update: try again before giving up until next start.
    private fun fetchAndUpload(userId: String, retriesLeft: Int) {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
            val token = if (task.isSuccessful) task.result else null
            if (token == null) {
                Log.w("FCM", "Failed to get FCM token", task.exception)
                if (retriesLeft > 0) scope.launch { delay(30_000L); fetchAndUpload(userId, retriesLeft - 1) }
                return@addOnCompleteListener
            }
            uploadToken(userId, token)
        }
    }

    /**
     * App came to the foreground: if notices were switched on or off in system settings since the token was last sent, send it again,
     * so the server neither skips a phone that can now show them nor counts one that cannot.
     */
    fun onAppForeground() {
        val sent = prefs.getInt(KEY_SENT_ENABLED, -1)
        if (sent == -1) return // never sent: the start-up registration sends it
        if (PushTokenPolicy.shouldResend(sent == 1, notificationsEnabled())) refresh()
    }

    /** Sends the token again for whoever is signed in, for example right after notifications were allowed. */
    fun refresh() {
        authRepository.currentUser?.uid?.let(::registerTokenForUser)
    }

    fun onTokenRefreshed(token: String) {
        scope.launch {
            val userId = authRepository.currentUser?.uid ?: userPreferences.userId.firstOrNull() ?: return@launch
            uploadToken(userId, token)
        }
    }

    @Synchronized
    private fun uploadToken(userId: String, token: String) {
        upload?.cancel() // the newest user and token win
        upload = scope.launch {
            if (!uploader.upload(userId, token)) Log.w("FCM", "Push token was not stored; trying again at the next start")
        }
    }
}

private const val KEY_SENT_ENABLED = "sent_notifications_enabled"

object PushTokenPolicy {
    /** Send the token again when the notification switch the server knows differs from the phone's. */
    fun shouldResend(sentEnabled: Boolean, enabledNow: Boolean): Boolean = sentEnabled != enabledNow
}
