package com.kreativekoala.vibecoder.util

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.R

object NotificationHelper {

    private const val CHANNEL_ID = "generation_complete"
    private const val NOTIFICATION_ID = 1001
    private const val SUGGEST_CHANNEL_ID = "next_step_suggestions"

    fun createChannel(context: Context) {
        val channel = NotificationChannel(
            CHANNEL_ID,
            context.appString(R.string.notif_channel_generation_name),
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = context.appString(R.string.notif_channel_generation_desc)
        }
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(channel)
        // Their own channel, so the person can also mute these in the phone's settings without losing build notices.
        manager.createNotificationChannel(
            NotificationChannel(SUGGEST_CHANNEL_ID, context.appString(R.string.nsug_channel_name), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.appString(R.string.nsug_channel_desc)
            }
        )
    }

    /**
     * An idea notice (data only from the server, so the words are written here in the person's language). The tap opens the app with its
     * ideas as chips; the two buttons switch suggestions off for this app or for all apps without opening anything.
     */
    fun showNextStepSuggest(context: Context, notice: com.kreativekoala.vibecoder.data.repository.NextStepNotice) {
        runCatching {
            val manager = context.getSystemService(NotificationManager::class.java)
            val open = Intent(context, MainActivity::class.java)
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            open.putExtra(PushOpen.EXTRA_KIND, com.kreativekoala.vibecoder.data.repository.NextStepPush.KIND)
            open.putExtra(PushOpen.EXTRA_PROJECT_ID, notice.projectId)
            open.putExtra(PushOpen.EXTRA_TOKEN, notice.open)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val tap = PendingIntent.getActivity(context, ("ns:" + notice.projectId).hashCode(), open, flags)
            fun stop(what: com.kreativekoala.vibecoder.data.repository.SuggestionStop, token: String): PendingIntent {
                val i = Intent(context, com.kreativekoala.vibecoder.service.NextStepStopReceiver::class.java)
                    .putExtra(com.kreativekoala.vibecoder.service.NextStepStopReceiver.EXTRA_SCOPE, what.name)
                    .putExtra(com.kreativekoala.vibecoder.service.NextStepStopReceiver.EXTRA_TOKEN, token)
                    .putExtra(PushOpen.EXTRA_PROJECT_ID, notice.projectId)
                return PendingIntent.getBroadcast(context, ("ns:${what.name}:" + notice.projectId).hashCode(), i, flags)
            }
            val body = if (notice.ideas.size == 1) context.appString(R.string.nsug_notice_body_one)
            else context.appString(R.string.nsug_notice_body_many, notice.ideas.size)
            val notification = NotificationCompat.Builder(context, SUGGEST_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(context.appString(R.string.nsug_notice_title))
                .setContentText(body)
                .setContentIntent(tap)
                .setAutoCancel(true)
                .addAction(0, context.appString(R.string.nsug_action_stop_app), stop(com.kreativekoala.vibecoder.data.repository.SuggestionStop.THIS_APP, notice.stopProject))
                .addAction(0, context.appString(R.string.nsug_action_stop_all), stop(com.kreativekoala.vibecoder.data.repository.SuggestionStop.ALL, notice.stopAll))
                .build()
            manager.notify(tagFor(notice.projectId), 0, notification)
            com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper.logNotifShown(com.kreativekoala.vibecoder.data.repository.NextStepPush.KIND)
        }
    }

    fun tagFor(projectId: String) = "ns:$projectId"

    /** The one reminder to change a first app (sent by the server the day after; text in the app language). Skipped if the person already did. */
    fun showTweakReminder(context: Context, projectId: String?) {
        if (com.kreativekoala.vibecoder.ui.nextstep.NextStepPrefs.isTweaked(context)) return
        com.kreativekoala.vibecoder.ui.nextstep.NextStepPrefs.markReminderDone(context) // the in-app banner would repeat it
        showGenerationComplete(
            context,
            title = context.appString(R.string.notif_tweak_reminder_title),
            body = context.appString(R.string.notif_tweak_reminder_body),
            projectId = projectId,
            kind = "tweak_reminder"
        )
    }

    fun showGenerationComplete(
        context: Context,
        title: String = context.appString(R.string.notif_generation_ready_title),
        body: String = context.appString(R.string.notif_generation_ready_body),
        projectId: String? = null,
        kind: String = "build_ready",
        autopilot: Boolean = false
    ) {
        // A notice is extra: whatever the system does with it, the screen that asked for it carries on.
        runCatching {
            val manager = context.getSystemService(NotificationManager::class.java)
            val open = Intent(context, MainActivity::class.java)
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            open.putExtra(PushOpen.EXTRA_KIND, kind)
            if (projectId != null) open.putExtra(PushOpen.EXTRA_PROJECT_ID, projectId)
            if (autopilot) open.putExtra(PushOpen.EXTRA_AUTOPILOT, "1")
            val tap = PendingIntent.getActivity(
                context, projectId?.hashCode() ?: 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build()
            // Tagged with the project like the server's notice (tag + id 0), so one project never shows two.
            if (projectId != null) manager.notify(projectId, 0, notification) else manager.notify(NOTIFICATION_ID, notification)
            com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper.logNotifShown(kind)
        }
    }
}
