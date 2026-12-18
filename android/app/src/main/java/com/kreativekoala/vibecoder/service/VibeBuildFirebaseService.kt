package com.kreativekoala.vibecoder.service

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.kreativekoala.vibecoder.data.repository.NextStepPush
import com.kreativekoala.vibecoder.util.NotificationHelper
import com.kreativekoala.vibecoder.util.PushOpen
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

@AndroidEntryPoint
class VibeBuildFirebaseService : FirebaseMessagingService() {

    @Inject
    lateinit var fcmTokenManager: FCMTokenManager

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.d("FCM", "New token: ${token.take(8)}...")
        fcmTokenManager.onTokenRefreshed(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        // The next-day reminder to change the first app: data only, so the notice is built here in the person's language.
        if (message.data[PushOpen.EXTRA_KIND] == "tweak_reminder") {
            NotificationHelper.showTweakReminder(applicationContext, message.data[PushOpen.EXTRA_PROJECT_ID])
            return
        }
        // An idea notice, also data only. A notice with a missing or odd field is dropped, never shown half-made.
        if (message.data[PushOpen.EXTRA_KIND] == NextStepPush.KIND) {
            NextStepPush.parse(message.data)?.let { NotificationHelper.showNextStepSuggest(applicationContext, it) }
            return
        }
        val title = message.notification?.title ?: return
        val body = message.notification?.body ?: return
        Log.d("FCM", "Message received: $title")
        NotificationHelper.showGenerationComplete(
            applicationContext, title, body,
            projectId = message.data[PushOpen.EXTRA_PROJECT_ID],
            kind = message.data[PushOpen.EXTRA_KIND] ?: "other",
            autopilot = message.data[PushOpen.EXTRA_AUTOPILOT] == "1"
        )
    }
}
