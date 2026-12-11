package com.kreativekoala.vibecoder.lifecycle

/** The person's answer to the one question about the daily record and the short questions after a problem. */
enum class ConsentState {
    UNSET, GRANTED, DECLINED;

    companion object {
        fun of(stored: Int): ConsentState = when (stored) { 1 -> GRANTED; 2 -> DECLINED; else -> UNSET }
    }

    val stored: Int get() = when (this) { UNSET -> 0; GRANTED -> 1; DECLINED -> 2 }
}

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * an endpoint and a key compiled in, a switch is on (local override, else the build default, which is OFF), and the person
 * said Allow to the wording that names what is sent. Nothing is sent, scheduled or even recorded otherwise.
 *
 * VibeBuild has no earlier analytics opt-in to reuse (Firebase, Meta and TikTok SDKs start with the app), so this feature
 * has its own consent, asked only once the switch is on.
 */
object LifecycleGate {
    /** The switch part only: would the feature run if the person had agreed? Decides whether the consent question is asked. */
    fun featureOn(baseUrl: String, appKey: String, override: Boolean?, buildDefault: Boolean): Boolean {
        if (LifecycleSender.validBase(baseUrl) == null || appKey.isBlank()) return false
        return override ?: buildDefault
    }

    fun active(featureOn: Boolean, consent: ConsentState): Boolean = featureOn && consent == ConsentState.GRANTED

    /** The consent dialog is shown only while the switch is on, the answer is unset, and the person is past sign-in and onboarding. */
    fun shouldAskConsent(featureOn: Boolean, consent: ConsentState, inApp: Boolean): Boolean =
        featureOn && consent == ConsentState.UNSET && inApp
}
