package com.kreativekoala.vibecoder

import android.app.Application
import android.os.SystemClock
import android.util.Log
import com.facebook.appevents.AppEventsLogger
import com.kreativekoala.vibecoder.service.FacebookSDKHelper
import com.kreativekoala.vibecoder.service.FirebaseAnalyticsHelper
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.service.FCMTokenManager
import com.kreativekoala.vibecoder.service.RegistrationSync
import com.kreativekoala.vibecoder.service.RealPurchasesGateway
import com.kreativekoala.vibecoder.service.RevenueCatIdentitySync
import com.kreativekoala.vibecoder.service.TikTokHelper
import com.kreativekoala.vibecoder.util.NotificationHelper
import com.kreativekoala.ratingkit.RatingKit
import com.kreativekoala.vibecoder.util.RatingConfig
import com.revenuecat.purchases.LogLevel
import com.revenuecat.purchases.Purchases
import com.revenuecat.purchases.PurchasesConfiguration
import dagger.hilt.android.HiltAndroidApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import java.io.IOException
import javax.inject.Inject

@HiltAndroidApp
class VibeBuildApplication : Application() {
    @Inject lateinit var authRepository: AuthRepository
    @Inject lateinit var api: com.kreativekoala.vibecoder.data.remote.VibeBuildApi
    @Inject lateinit var fcmTokenManager: FCMTokenManager

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate() {
        // Every start below runs one after the other on the main thread: name each one, so a launch ANR can be traced to a step.
        val trace = StartupTrace(SystemClock::uptimeMillis)
        trace.step("hilt")
        // Reported from a background thread (the main thread may never reach the end of onCreate if Android kills the launch for an
        // ANR). Started first so a slow Hilt or reporter start is covered too; the report waits until the reporter is armed.
        trace.watch(limitMs = StartupTrace.SLOW_MS) { step, context ->
            Log.w("StartupTrace", "still in $step: $context")
            val giveUp = SystemClock.uptimeMillis() + 60_000
            while (!FailureReporter.isArmed && SystemClock.uptimeMillis() < giveUp) Thread.sleep(100)
            FailureReporter.failure("App start", message = "onCreate slow in step $step", context = context) // i18n-ok: report wire value
        }
        super.onCreate()
        trace.step("failure_reporter")
        // Device facts on every lifecycle heartbeat and signal (robot filtering, owner 2026-12-25). Evaluated on the sender's thread.
        com.kreativekoala.vibecoder.lifecycle.LifecycleSender.extras = { com.kreativekoala.ratingkit.DeviceTags.fields(this) }
        FailureReporter.init(this, "vibebuild", "afr_271ab956be760e9f9b82ef912577ed22", BuildConfig.VERSION_NAME)
        // The previous run's native crash (abort message, thread name), which the Java crash handler cannot see. Background thread.
        NativeExitReporter.reportPrevious(this)
        trace.step("notification_channel")
        NotificationHelper.createChannel(this)
        trace.step("lifecycle")
        // Install lifecycle record + short questions: inert unless the switch, endpoint, key and the person's Allow are all present (default OFF).
        com.kreativekoala.vibecoder.lifecycle.LifecycleReporter.init(this)
        com.kreativekoala.vibecoder.ui.telegram.PromoEvents.init(api) // Telegram promotion usage counts
        com.kreativekoala.vibecoder.analytics.ScreenEvents.init(api) // Apps / Browse / Account tab and Browse app opens
        com.kreativekoala.vibecoder.ui.nextstep.NextStepEvents.init(api) // next-step card (publish, tweak) usage counts

        // Initialize Facebook SDK for Meta Ads attribution
        trace.step("meta")
        AppEventsLogger.activateApp(this)
        FacebookSDKHelper.initialize(this)

        // Initialize Firebase Analytics for Google Ads conversion tracking
        trace.step("firebase")
        FirebaseAnalyticsHelper.initialize(this)

        // Initialize TikTok Events SDK for install attribution
        trace.step("tiktok")
        TikTokHelper.initialize(this)

        // Initialize RatingKit. Its events go to Firebase Analytics like MeetingMind's, and also to id-free daily counters in
        // Supabase app_lifecycle.prompt_counters (lifecycle/RatingCounters.kt, as GymLog and SurfSense): is the review card ever reached?
        trace.step("counters")
        com.kreativekoala.vibecoder.lifecycle.RatingCounters.init(this)
        // Steps a new install takes to its first app, before and after sign-in (id-free counters, same store; analytics/ActivationSteps.kt).
        com.kreativekoala.vibecoder.analytics.ActivationSteps.start(this)
        trace.step("rating_kit")
        RatingKit.setEventListener { FirebaseAnalyticsHelper.logRating(it.analyticsName, it.analyticsParams); com.kreativekoala.vibecoder.lifecycle.RatingCounters.onRating(it); com.kreativekoala.vibecoder.util.RatingFallback.onRating(this, it) }
        RatingKit.init(this, appId = "vibebuild", config = RatingConfig.VIBEBUILD)

        // In-app updates (RatingKit-Android :update): Play's update dialog at a calm moment (a finished build, change, publish or
        // export, then back on the main screen), behind the remote flag kreativekoala.llc/app-flags/<pkg>.json (missing = off),
        // and the "Update available / What's new" card from the per-app changelog feed (:whatsnew, started here).
        // Events (update_prompt_shown, ...: version codes and surface only) go to Firebase Analytics.
        trace.step("in_app_update")
        com.kreativekoala.update.InAppUpdate.init(this, com.kreativekoala.update.InAppUpdate.Config(
            analytics = { name, params -> FirebaseAnalyticsHelper.logRating(name, params) },
        ))

        // "Enjoying VibeBuild?" (RatingKit-Android :enjoy): feedback for us only, never decides whether Play's review card shows.
        trace.step("enjoy")
        com.kreativekoala.enjoy.Enjoy.init(this, com.kreativekoala.vibecoder.util.EnjoyPrompt.config(getString(R.string.app_name)))
        com.kreativekoala.enjoy.Enjoy.setEventListener { name, params ->
            FirebaseAnalyticsHelper.logEnjoyEvent(name, params)
            com.kreativekoala.vibecoder.lifecycle.RatingCounters.onEnjoy(name, params)
        }
        // What the person just did (build, change, export, publish, quick edit), on enjoy_prompt_shown / enjoy_yes / enjoy_no and the
        // Yes/No answer row (install_hash, last_action, last_outcome, last_error_code...). Built after the card shows, off the main thread.
        com.kreativekoala.enjoy.SessionTrail.init(this)
        com.kreativekoala.enjoy.Enjoy.setContextProvider { com.kreativekoala.enjoy.SessionTrail.snapshot() }

        // Fix notices (RatingKit-Android :notices): "we're fixing a problem you ran into" / "it's fixed", from the fix harness via the
        // failure-reporter Worker. Inert until the Worker serves notices. Ids are hashed on the phone: the lifecycle install id.
        trace.step("notices")
        com.kreativekoala.notices.Notices.init(this, com.kreativekoala.notices.Notices.Config(
            appId = "vibebuild",
            ids = { listOf(com.kreativekoala.vibecoder.lifecycle.LifecycleReporter.installId()) },
            analytics = { name, params -> FirebaseAnalyticsHelper.logRating(name, params) },
        ))

        // Initialize RevenueCat
        trace.step("revenuecat")
        Purchases.logLevel = if (BuildConfig.DEBUG) LogLevel.DEBUG else LogLevel.WARN
        Purchases.configure(
            PurchasesConfiguration.Builder(this, "goog_ukOquwcrZdyypGtQDKkJDEeoBuY")
                .build()
        )

        // Register the signed-in account on the server at every launch and sign-in, then give it this device's push token.
        trace.step("account_sync")
        val registration = RegistrationSync(
            register = authRepository::register,
            onRegistered = fcmTokenManager::registerTokenForUser,
            // No signal is not an app failure (the next launch tries again); anything else is reported.
            onGaveUp = { if (it !is IOException) FailureReporter.failure("Account registration", it) }
        )
        appScope.launch { registration.run(authRepository.observeAuthState()) }

        // Identify RevenueCat as the signed-in Supabase user (covers email, Google and a restored session), and reset on sign-out.
        val identity = RevenueCatIdentitySync(RealPurchasesGateway())
        appScope.launch {
            authRepository.observeUserId().collectLatest { uid -> identity.apply(uid) }
        }
        Log.i("StartupTrace", "onCreate ms: ${trace.finish()}")
    }
}
