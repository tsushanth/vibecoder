package com.kreativekoala.vibecoder.lifecycle

/**
 * The person's choice about the daily record and the short questions. [UNSET] is the default: outside the EEA, UK and Switzerland it
 * means "on, after the notice was shown"; inside them (or when the country is unknown) it means "off until Allow".
 */
enum class ConsentState {
    UNSET, GRANTED, DECLINED;

    companion object {
        fun of(stored: Int): ConsentState = when (stored) { 1 -> GRANTED; 2 -> DECLINED; else -> UNSET }
    }

    val stored: Int get() = when (this) { UNSET -> 0; GRANTED -> 1; DECLINED -> 2 }
}

/**
 * Which phones must tap Allow before anything is sent: the EEA, the UK and Switzerland. Decided from the country signals the phone
 * already has (SIM country, network country, locale region). Fails closed: if any signal is one of those countries, or no usable signal
 * exists at all, the phone is treated as inside.
 */
object RegionGate {
    /** EU members, Iceland, Liechtenstein and Norway (EEA), the UK (and its Crown dependencies), Switzerland, and the EU's French overseas regions. */
    val ALLOW_REQUIRED: Set<String> = setOf(
        "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
        "IS", "LI", "NO",
        "GB", "UK", "IM", "JE", "GG",
        "CH",
        "GF", "GP", "MQ", "RE", "YT",
    )

    private val CODE = Regex("^[A-Z]{2}$")

    /** [signals] are two-letter country codes in any case, or null/blank/garbage when a signal is missing. */
    fun requiresAllow(signals: List<String?>): Boolean {
        val known = signals.mapNotNull { it?.trim()?.uppercase()?.takeIf { c -> CODE.matches(c) } }
        if (known.isEmpty()) return true // unknown: treat as inside
        return known.any { it in ALLOW_REQUIRED }
    }
}

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * an endpoint and a key compiled in, a switch is on (local override, else the build default, which is OFF), and then
 *  - the person turned it off in Account: never;
 *  - the person turned it on (Allow, or the Account switch): yes;
 *  - otherwise, on a phone outside the EEA, UK and Switzerland: yes once the notice has been shown; inside them: no.
 *
 * VibeBuild has no analytics opt-in to reuse (Firebase, Meta and TikTok SDKs start with the app), so this feature has its own
 * choice, asked only once the switch is on.
 */
object LifecycleGate {
    /** The switch part only: would the feature run for some people? Decides whether the notice and the Account row exist. */
    fun featureOn(baseUrl: String, appKey: String, override: Boolean?, buildDefault: Boolean): Boolean {
        if (LifecycleSender.validBase(baseUrl) == null || appKey.isBlank()) return false
        return override ?: buildDefault
    }

    fun active(featureOn: Boolean, consent: ConsentState, requiresAllow: Boolean, noticeShown: Boolean): Boolean {
        if (!featureOn) return false
        return when (consent) {
            ConsentState.DECLINED -> false
            ConsentState.GRANTED -> true
            ConsentState.UNSET -> !requiresAllow && noticeShown
        }
    }

    /** The one-time notice: only while the switch is on, the person has not chosen yet, has not dealt with the notice, and is past sign-in. */
    fun shouldShowNotice(featureOn: Boolean, consent: ConsentState, noticeDone: Boolean, inApp: Boolean): Boolean =
        featureOn && consent == ConsentState.UNSET && !noticeDone && inApp
}
