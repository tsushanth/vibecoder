package com.kreativekoala.vibecoder.update

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper

/**
 * Google Play in-app update, flexible: Play downloads the new version in the background and the app offers "Restart" when it is
 * ready. Create it in the activity's onCreate (it registers an activity-result launcher), then call [onResume], [onPause] and
 * [onDestroy] from the matching activity callbacks.
 *
 * Every failure (no Play, no network, a Play error) is logged and swallowed: this must never crash or block the app.
 * Only builds installed from Play can be updated this way.
 */
class InAppUpdateManager(
    private val activity: ComponentActivity,
    private val canInterrupt: () -> Boolean = { true },
    private val onDownloaded: () -> Unit,
) {
    private val prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val appUpdateManager: AppUpdateManager? = try {
        AppUpdateManagerFactory.create(activity.applicationContext)
    } catch (e: Throwable) {
        Log.w(TAG, "In-app updates unavailable: ${e.message}")
        null
    }

    private var listenerRegistered = false
    private val installListener = InstallStateUpdatedListener { state ->
        try {
            when (state.installStatus()) {
                InstallStatus.DOWNLOADED -> {
                    FirebaseAnalyticsHelper.logUpdateEvent(FirebaseAnalyticsHelper.UPDATE_DOWNLOADED)
                    unregisterListener()
                    onDownloaded()
                }
                InstallStatus.FAILED, InstallStatus.CANCELED -> unregisterListener()
                else -> Unit
            }
        } catch (e: Throwable) {
            Log.w(TAG, "Install state callback failed: ${e.message}")
        }
    }

    private val launcher = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        try {
            if (result.resultCode == Activity.RESULT_OK) {
                prefs.edit().putInt(KEY_ACCEPTED_VERSION, prefs.getInt(KEY_LAST_VERSION, 0)).apply()
                FirebaseAnalyticsHelper.logUpdateEvent(FirebaseAnalyticsHelper.UPDATE_ACCEPTED)
            } else {
                Log.d(TAG, "Update flow ended with result ${result.resultCode}")
                unregisterListener()
            }
        } catch (e: Throwable) {
            Log.w(TAG, "Update result handling failed: ${e.message}")
        }
    }

    fun onResume() {
        val manager = appUpdateManager ?: return
        try {
            noteCompletedUpdate()
            manager.appUpdateInfo
                .addOnSuccessListener { info -> handle(manager, info) }
                .addOnFailureListener { e -> Log.d(TAG, "Update check failed: ${e.message}") }
        } catch (e: Throwable) {
            Log.w(TAG, "Update check threw: ${e.message}")
        }
    }

    fun onPause() = unregisterListener()

    fun onDestroy() = unregisterListener()

    /** Installs the downloaded update and restarts the app. */
    fun completeUpdate() {
        try {
            appUpdateManager?.completeUpdate()
        } catch (e: Throwable) {
            Log.w(TAG, "completeUpdate failed: ${e.message}")
        }
    }

    private fun handle(manager: AppUpdateManager, info: AppUpdateInfo) {
        try {
            val status = info.installStatus()
            if (status == InstallStatus.DOWNLOADED) {
                onDownloaded()
                return
            }
            if (status == InstallStatus.PENDING || status == InstallStatus.DOWNLOADING) {
                registerListener(manager)
                return
            }
            val type = if (ALLOW_IMMEDIATE_FOR_HIGH_PRIORITY && info.updatePriority() >= IMMEDIATE_MIN_PRIORITY &&
                info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) AppUpdateType.IMMEDIATE else AppUpdateType.FLEXIBLE
            val now = System.currentTimeMillis()
            val available = info.availableVersionCode()
            val go = UpdatePromptPolicy.shouldPrompt(
                installerIsPlay = UpdatePromptPolicy.isPlayInstaller(installerPackage()),
                updateAvailable = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE,
                flexibleAllowed = info.isUpdateTypeAllowed(type),
                stalenessDays = info.clientVersionStalenessDays(),
                versionCode = available,
                lastPromptedVersion = prefs.getInt(KEY_LAST_VERSION, 0),
                lastPromptedAtMillis = prefs.getLong(KEY_LAST_AT, 0L),
                nowMillis = now,
                canInterrupt = canInterrupt(),
            )
            if (!go) return
            if (type == AppUpdateType.FLEXIBLE) registerListener(manager)
            val started = manager.startUpdateFlowForResult(info, launcher, AppUpdateOptions.newBuilder(type).build())
            if (started) {
                prefs.edit().putInt(KEY_LAST_VERSION, available).putLong(KEY_LAST_AT, now).apply()
                FirebaseAnalyticsHelper.logUpdateEvent(FirebaseAnalyticsHelper.UPDATE_PROMPT_SHOWN)
            } else {
                unregisterListener()
            }
        } catch (e: Throwable) {
            Log.w(TAG, "Update handling failed: ${e.message}")
            unregisterListener()
        }
    }

    /** The app now runs the version the person accepted: count it once (the app restarts on install, so this is seen on the next launch). */
    private fun noteCompletedUpdate() {
        val accepted = prefs.getInt(KEY_ACCEPTED_VERSION, 0)
        if (accepted > 0 && BuildConfig.VERSION_CODE >= accepted) {
            prefs.edit().remove(KEY_ACCEPTED_VERSION).apply()
            FirebaseAnalyticsHelper.logUpdateEvent(FirebaseAnalyticsHelper.UPDATE_COMPLETED)
        }
    }

    private fun registerListener(manager: AppUpdateManager) {
        if (listenerRegistered) return
        manager.registerListener(installListener)
        listenerRegistered = true
    }

    private fun unregisterListener() {
        if (!listenerRegistered) return
        listenerRegistered = false
        try {
            appUpdateManager?.unregisterListener(installListener)
        } catch (e: Throwable) {
            Log.w(TAG, "unregisterListener failed: ${e.message}")
        }
    }

    @Suppress("DEPRECATION")
    private fun installerPackage(): String? = try {
        val pm = activity.packageManager
        if (Build.VERSION.SDK_INT >= 30) pm.getInstallSourceInfo(activity.packageName).installingPackageName
        else pm.getInstallerPackageName(activity.packageName)
    } catch (e: PackageManager.NameNotFoundException) {
        null
    } catch (e: Throwable) {
        null
    }

    companion object {
        private const val TAG = "InAppUpdate"
        private const val PREFS_NAME = "vibebuild_inapp_update"
        private const val KEY_LAST_VERSION = "last_prompted_version"
        private const val KEY_LAST_AT = "last_prompted_at"
        private const val KEY_ACCEPTED_VERSION = "accepted_version"

        /** Off by default: a blocking IMMEDIATE update is only ever used for an update Play marks priority 4 or 5, and only when this is turned on. */
        const val ALLOW_IMMEDIATE_FOR_HIGH_PRIORITY = false
        const val IMMEDIATE_MIN_PRIORITY = 4
    }
}
