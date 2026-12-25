package com.kreativekoala.vibecoder.service

import android.content.Context
import android.os.Bundle
import android.util.Log
import com.google.firebase.analytics.FirebaseAnalytics
import com.google.firebase.analytics.ktx.analytics
import com.google.firebase.ktx.Firebase

object FirebaseAnalyticsHelper {
    private const val TAG = "FirebaseAnalytics"

    private var firebaseAnalytics: FirebaseAnalytics? = null
    private var isInitialized = false

    fun initialize(context: Context) {
        try {
            firebaseAnalytics = Firebase.analytics
            isInitialized = true
            Log.d(TAG, "Firebase Analytics initialized")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to initialize Firebase Analytics: ${e.message}")
        }
        // Robot filtering (owner 2026-12-25): GA4 user properties (names <= 24 chars, values <= 36).
        try {
            val t = com.kreativekoala.ratingkit.DeviceTags.get(context)
            setUserProperty("robot_suspect", t.robotSuspect.toString())
            setUserProperty("robot_reason", t.robotReason ?: "none")
            setUserProperty("prtest", t.prtest.toString())
            setUserProperty("installer", (t.installer ?: "none").take(36))
        } catch (_: Throwable) {}
    }

    fun setUserId(userId: String?) {
        firebaseAnalytics?.setUserId(userId)
    }

    fun setUserProperty(name: String, value: String?) {
        firebaseAnalytics?.setUserProperty(name, value)
    }

    // Standard Events

    fun logAppOpen() {
        logEvent(FirebaseAnalytics.Event.APP_OPEN)
    }

    fun logScreenView(screenName: String, screenClass: String? = null) {
        val params = Bundle().apply {
            putString(FirebaseAnalytics.Param.SCREEN_NAME, screenName)
            screenClass?.let { putString(FirebaseAnalytics.Param.SCREEN_CLASS, it) }
        }
        logEvent(FirebaseAnalytics.Event.SCREEN_VIEW, params)
    }

    fun logSignUp(method: String) {
        val params = Bundle().apply {
            putString(FirebaseAnalytics.Param.METHOD, method)
        }
        logEvent(FirebaseAnalytics.Event.SIGN_UP, params)
    }

    fun logLogin(method: String) {
        val params = Bundle().apply {
            putString(FirebaseAnalytics.Param.METHOD, method)
        }
        logEvent(FirebaseAnalytics.Event.LOGIN, params)
    }

    // Onboarding Events

    fun logOnboardingStarted() {
        logEvent("onboarding_started")
    }

    fun logOnboardingCompleted() {
        logEvent("onboarding_completed")
    }

    fun logOnboardingSkipped(atPage: Int) {
        val params = Bundle().apply {
            putInt("at_page", atPage)
        }
        logEvent("onboarding_skipped", params)
    }

    // Subscription Events

    fun logPaywallViewed(source: String? = null) {
        val params = Bundle().apply {
            source?.let { putString("source", it) }
        }
        logEvent("paywall_viewed", params)
    }

    fun logSubscriptionStarted(productId: String, isTrial: Boolean = false) {
        val params = Bundle().apply {
            putString("product_id", productId)
            putBoolean("is_trial", isTrial)
        }
        logEvent("subscription_started", params)
    }

    fun logPurchaseCompleted(productId: String, revenue: Double? = null) {
        val params = Bundle().apply {
            putString("product_id", productId)
            revenue?.let { putDouble(FirebaseAnalytics.Param.VALUE, it) }
            putString(FirebaseAnalytics.Param.CURRENCY, "USD")
        }
        logEvent(FirebaseAnalytics.Event.PURCHASE, params)
    }

    // App Generation Events

    fun logGenerationStarted(hasReferenceImage: Boolean = false) {
        val params = Bundle().apply {
            putBoolean("has_reference_image", hasReferenceImage)
        }
        logEvent("generation_started", params)
    }

    /** Activation funnel: the first build started on this install (sign-up to first build). */
    fun logFirstBuildStarted(hasReferenceImage: Boolean = false) {
        val params = Bundle().apply {
            putBoolean("has_reference_image", hasReferenceImage)
        }
        logEvent("signup_to_first_build_started", params)
    }

    fun logGenerationCompleted(durationSeconds: Long? = null) {
        val params = Bundle().apply {
            durationSeconds?.let { putLong("duration_seconds", it) }
        }
        logEvent("generation_completed", params)
    }

    fun logGenerationFailed(error: String? = null) {
        val params = Bundle().apply {
            error?.let { putString("error", it) }
        }
        logEvent("generation_failed", params)
    }

    // Project Events

    fun logProjectSaved(projectId: String? = null) {
        val params = Bundle().apply {
            projectId?.let { putString("project_id", it) }
        }
        logEvent("project_saved", params)
    }

    fun logProjectShared() {
        logEvent("project_shared")
    }

    /** First-visitor kit on a published app: [channel] is one of whatsapp, telegram, qr_shown. No address or text is sent. */
    fun logShareChannel(channel: String) {
        logEvent("project_share_channel", Bundle().apply { putString("channel", channel) })
    }

    fun logProjectDeleted() {
        logEvent("project_deleted")
    }

    fun logBrowseExplored() {
        logEvent("browse_explored")
    }

    fun logLivePreviewOpened() {
        logEvent("live_preview_opened")
    }

    // Usage Events

    fun logDailyLimitReached() {
        logEvent("daily_limit_reached")
    }

    // Core Logging

    /** "Enjoying VibeBuild?" events (RatingKit-Android :enjoy). Never carries the typed text; has_text is a boolean. */
    fun logEnjoyEvent(name: String, params: Map<String, String>) {
        val b = Bundle()
        for ((k, v) in params) if (k == "has_text") b.putBoolean(k, v.toBoolean()) else b.putString(k, v)
        logEvent(name, b)
    }

    /**
     * Play review card events (RatingKit.setEventListener): rating_ask = requested, rating_flow = finished (likely_shown is a
     * timing guess, Google never says), rating_request_failed = failed, rating_blocked = not asked (reason). Counters,
     * reasons and timings only; no user data.
     */
    fun logRating(name: String, params: Map<String, String>) {
        val b = Bundle()
        for ((k, v) in params) b.putString(k, v)
        logEvent(name, b)
    }

    // Notifications (owner 2026-12-25): event names and closed labels only, never a title or body.
    private val notifKinds = setOf("build_ready", "build_failed", "tweak_reminder", "other", "next_step_suggest")

    private fun notifKind(kind: String?) = kind?.takeIf { it in notifKinds } ?: "other"

    fun logNotifShown(kind: String?) = logEvent("notif_shown", Bundle().apply { putString("kind", notifKind(kind)) })

    fun logNotifOpened(kind: String?) = logEvent("notif_opened", Bundle().apply { putString("kind", notifKind(kind)) })

    fun logNotifPermission(granted: Boolean, source: String) =
        logEvent("notif_permission", Bundle().apply { putString("result", if (granted) "granted" else "denied"); putString("source", source) })

    private fun logEvent(eventName: String, params: Bundle? = null) {
        if (!isInitialized) {
            Log.w(TAG, "Firebase Analytics not initialized, skipping event: $eventName")
            return
        }
        try {
            firebaseAnalytics?.logEvent(eventName, params)
            Log.d(TAG, "Logged event: $eventName")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to log event $eventName: ${e.message}")
        }
    }
}
