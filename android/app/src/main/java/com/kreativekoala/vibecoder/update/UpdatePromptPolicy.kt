package com.kreativekoala.vibecoder.update

/**
 * When to offer the Google Play in-app update (flexible). A pure function so every rule is covered by JVM tests.
 * The prompt is a Play dialog that covers the app, so it is held back while the app cannot be interrupted.
 */
object UpdatePromptPolicy {
    const val PLAY_INSTALLER = "com.android.vending"

    /** A new version is not offered until the installed one is at least this many days behind (null = Play has not said yet). */
    const val MIN_STALENESS_DAYS = 2

    /** The same version is not offered again within this many days. */
    const val REPROMPT_DAYS = 7

    private const val DAY_MS = 24L * 60 * 60 * 1000

    fun shouldPrompt(
        installerIsPlay: Boolean,
        updateAvailable: Boolean,
        flexibleAllowed: Boolean,
        stalenessDays: Int?,
        versionCode: Int,
        lastPromptedVersion: Int,
        lastPromptedAtMillis: Long,
        nowMillis: Long,
        canInterrupt: Boolean = true,
    ): Boolean {
        if (!installerIsPlay) return false
        if (!updateAvailable || !flexibleAllowed) return false
        if (stalenessDays != null && stalenessDays < MIN_STALENESS_DAYS) return false
        val promptedThisVersionRecently = lastPromptedVersion == versionCode &&
            nowMillis - lastPromptedAtMillis < REPROMPT_DAYS * DAY_MS
        if (promptedThisVersionRecently) return false
        return canInterrupt
    }

    fun isPlayInstaller(installingPackage: String?): Boolean = installingPackage == PLAY_INSTALLER
}

/**
 * Where the app is right now, for the update prompt only. Set from the screens; read when Play reports an update.
 * No update dialog while the person is signing in, in onboarding, at a paywall, or while a build or change is running.
 */
object UpdateInterruptGuard {
    private val quietRoutes = setOf("landing", "sign_in", "onboarding", "paywall", "subscriptions", "subscriptions/hard")

    @Volatile var route: String? = null
    @Volatile var buildRunning: Boolean = false

    /** False until a screen has been seen (first launch) and in the situations above. */
    fun canInterrupt(): Boolean {
        val r = route ?: return false
        return !isQuiet(r, buildRunning)
    }

    fun isQuiet(route: String, buildRunning: Boolean): Boolean = buildRunning || route in quietRoutes
}
