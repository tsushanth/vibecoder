package com.kreativekoala.vibecoder.lifecycle

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.kreativekoala.vibecoder.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Entry point for the install lifecycle record: session count, last screen, last error, and a heartbeat sent at most once per
 * UTC day by WorkManager (network required, never on the main thread, failures are silent and back off).
 *
 * Does nothing at all unless [LifecycleGate] says so: endpoint + key compiled in, the switch on (default OFF), and the person's
 * Allow. Declining or withdrawing deletes the on-phone record and stops the work. Why this cannot see an uninstall itself:
 * Android sends the app no signal when it is removed, so "gone" is inferred server-side from missing heartbeats
 * (see docs/uninstall-capture.md).
 */
object LifecycleReporter {
    private const val TAG = "Lifecycle"
    private const val PREFS = "lifecycle_flags"
    private const val WORK_DAILY = "lifecycle_heartbeat"
    private const val WORK_NOW = "lifecycle_heartbeat_now"

    @Volatile private var appCtx: Context? = null
    @Volatile private var recorder: LifecycleRecorder? = null
    @Volatile private var on = false
    @Volatile private var switchedOn = false
    private val _consent = MutableStateFlow(ConsentState.UNSET)

    /** The person's answer, for the consent dialog and the Account switch. */
    val consent: StateFlow<ConsentState> = _consent.asStateFlow()

    /** Everything holds and the feature is running. */
    val enabled: Boolean get() = on

    /** The switch (flag, endpoint, key) is on, whatever the person has said: the consent question and the Account row appear then. */
    val featureOn: Boolean get() = switchedOn

    /** Call once from Application.onCreate. Cheap; never throws. */
    fun init(context: Context) {
        appCtx = context.applicationContext
        refresh()
    }

    /** Recomputes the gate and schedules or cancels the daily work. */
    fun refresh() {
        val c = appCtx ?: return
        try {
            _consent.value = ConsentState.of(prefs(c).getInt("consent", 0))
            switchedOn = LifecycleGate.featureOn(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY, opt(c, "override"), BuildConfig.LIFECYCLE_DEFAULT)
            on = LifecycleGate.active(switchedOn, _consent.value)
            val wm = WorkManager.getInstance(c)
            if (on) {
                wm.enqueueUniquePeriodicWork(
                    WORK_DAILY, ExistingPeriodicWorkPolicy.KEEP,
                    // 24 h period with a 6 h flex window: the phones of one day do not all call in the same minute.
                    PeriodicWorkRequestBuilder<HeartbeatWorker>(24, TimeUnit.HOURS, 6, TimeUnit.HOURS)
                        .setConstraints(constraints()).build()
                )
            } else {
                wm.cancelUniqueWork(WORK_DAILY)
                wm.cancelUniqueWork(WORK_NOW)
            }
        } catch (t: Throwable) {
            on = false
            Log.d(TAG, "lifecycle off: ${t.message}")
        }
    }

    /** The person answered the consent question (dialog or Account switch). Declining or withdrawing deletes the record on the phone. */
    fun setConsent(granted: Boolean) {
        val c = appCtx ?: return
        if (!switchedOn) return // the question is never asked while the feature is off
        prefs(c).edit().putInt("consent", (if (granted) ConsentState.GRANTED else ConsentState.DECLINED).stored).apply()
        if (!granted) {
            recorder?.wipe() ?: LifecycleRecorder(FileJsonStore(stateFile(c))).wipe()
            RiskPrompts.wipe(c)
        }
        refresh()
    }

    /** Once per cold start. Returns days since the previous cold start (null: first ever, or feature off). */
    fun onSessionStart(): Long? {
        if (!on) return null
        val r = recorder() ?: return null
        val now = System.currentTimeMillis()
        val gap = r.onSessionStart(now)
        if (r.heartbeatDue(now)) {
            // WorkManager's daily slot can be delayed for days by battery buckets; a cold start nudges one run.
            runCatching {
                WorkManager.getInstance(appCtx!!).enqueueUniqueWork(
                    WORK_NOW, ExistingWorkPolicy.KEEP, OneTimeWorkRequestBuilder<HeartbeatWorker>().setConstraints(constraints()).build()
                )
            }
        }
        return gap
    }

    fun onScreen(route: String?) { if (on) recorder()?.onScreen(route) }
    fun onError(code: String) { if (on) recorder()?.onError(code) }
    fun lastScreen(): String? = if (on) recorder()?.snapshot()?.lastScreen else null
    fun lastError(): String? = if (on) recorder()?.snapshot()?.lastError else null

    /** The same random id the heartbeat uses, or null while the feature is off. It is also sent with an answer, so the two join. */
    fun installId(): String? = if (on) recorder()?.installId() else null

    /** Debug/adb override. null = follow the build default. */
    fun setOverride(c: Context, value: Boolean?) {
        prefs(c).edit().apply { if (value == null) remove("override") else putBoolean("override", value) }.apply()
        refresh()
    }

    /** Called by [HeartbeatWorker]. Blocking network; never throws. */
    internal fun runHeartbeat() {
        if (!on) return
        val c = appCtx ?: return
        val r = recorder() ?: return
        val now = System.currentTimeMillis()
        if (!r.heartbeatDue(now)) return
        val sender = LifecycleSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY)
        if (!sender.configured) return
        val body = HeartbeatPayload.build(r.snapshot(), facts(c))
        when (sender.post(LifecycleSender.HEARTBEAT, body)) {
            SendOutcome.SENT -> r.markHeartbeatSent(now)
            SendOutcome.RETRY_LATER, SendOutcome.DROP -> r.markHeartbeatFailed(now)
        }
        RiskPrompts.flushPending(c)
    }

    private fun facts(c: Context): DeviceFacts {
        val info = try { c.packageManager.getPackageInfo(c.packageName, 0) } catch (e: PackageManager.NameNotFoundException) { null }
        val locale = Locale.getDefault()
        return DeviceFacts(
            appVersion = BuildConfig.VERSION_NAME, versionCode = BuildConfig.VERSION_CODE, osSdk = Build.VERSION.SDK_INT,
            model = Build.MODEL ?: "", country = locale.country.takeIf { it.length == 2 }, lang = locale.language.takeIf { it.length in 2..3 },
            installedDay = info?.firstInstallTime?.takeIf { it > 0 }?.let { epochDay(it) },
        )
    }

    private fun recorder(): LifecycleRecorder? {
        recorder?.let { return it }
        val c = appCtx ?: return null
        return synchronized(this) { recorder ?: LifecycleRecorder(FileJsonStore(stateFile(c))).also { recorder = it } }
    }

    /** noBackupFilesDir: not part of Auto Backup, so a restore onto a new phone starts a new install id (one record per install). */
    internal fun stateFile(c: Context) = File(c.noBackupFilesDir, "lifecycle_v1.json")
    internal fun promptFile(c: Context) = File(c.noBackupFilesDir, "lifecycle_prompts_v1.json")
    private fun constraints() = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build()
    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun opt(c: Context, key: String): Boolean? = prefs(c).takeIf { it.contains(key) }?.getBoolean(key, false)
}

/** Runs [LifecycleReporter.runHeartbeat]. Always reports success: a failed heartbeat is retried by the recorder's own back-off, not by WorkManager. */
class HeartbeatWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        try { LifecycleReporter.runHeartbeat() } catch (_: Throwable) {}
        return Result.success()
    }
}
