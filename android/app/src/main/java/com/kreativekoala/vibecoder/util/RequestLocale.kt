package com.kreativekoala.vibecoder.util

import android.app.LocaleManager
import android.content.Context
import android.content.res.Resources
import android.os.Build
import androidx.core.os.ConfigurationCompat
import java.util.Locale

/**
 * The language fields the app adds to signup / session / project-create requests, so the backend can tell which languages and
 * regions people come from. Both are optional on the wire (old backends ignore unknown fields, old apps do not send them):
 *  - `locale`: the device locale as a plain BCP-47 tag, language[-Script][-REGION] ("pt-BR", "zh-Hant-TW"). Extensions and variants
 *    are dropped on purpose: Android 14+ adds "-u-" keywords for regional preferences and numbering systems (en-US-u-fw-mon-mu-celsius,
 *    ar-EG-u-nu-latn, th-TH-u-nu-thai) and a few locales carry a variant (ca-ES-valencia, de-DE-1996); none of those is a language
 *    setting worth aggregating, and the backend accepts only the plain shape. No location permission or SDK is involved, it is the
 *    language setting the person already chose in Android.
 *  - `uiLanguage`: the language the app is showing ([AppLanguage.current], which follows the in-app picker), so a person who runs
 *    a Russian phone with the app set to English is told apart from one who runs it in Russian.
 * Never any text, name or prompt.
 */
object RequestLocale {
    /** Where the phone's own locale list comes from. A seam, so tests can tell a right source from a wrong one. */
    fun interface SystemLocales {
        /** The phone's locales in order of preference, ignoring the app's own language choice; null or empty when unknown. */
        fun get(): List<Locale>?
    }

    @Volatile
    internal var systemLocales: SystemLocales = SystemLocales { fromResources() }

    /** Call once at startup: from Android 13 the phone's locales are asked from the LocaleManager, which ignores per-app languages. */
    fun init(context: Context) {
        val app = context.applicationContext
        systemLocales = SystemLocales {
            pickSystemLocales(
                Build.VERSION.SDK_INT,
                { if (Build.VERSION.SDK_INT >= 33) app.getSystemService(LocaleManager::class.java)?.systemLocales?.let { l -> (0 until l.size()).map { l.get(it) } } else null },
                { fromResources() },
            )
        }
    }

    private fun fromResources(): List<Locale>? {
        val list = ConfigurationCompat.getLocales(Resources.getSystem().configuration)
        return (0 until list.size()).mapNotNull { list.get(it) }
    }

    /** Android 13+: the LocaleManager's system locales when it has any; otherwise (and before 13) the system resources. */
    internal fun pickSystemLocales(sdkInt: Int, fromLocaleManager: () -> List<Locale>?, fromResources: () -> List<Locale>?): List<Locale>? {
        if (sdkInt >= 33) fromLocaleManager()?.takeIf { it.isNotEmpty() }?.let { return it }
        return fromResources()
    }

    /** The plain BCP-47 tag (language[-Script][-REGION]) for [locale], or null when there is none worth sending (missing or "und"). */
    fun tagOf(locale: Locale?): String? {
        if (locale == null) return null
        val tag = try {
            Locale.Builder()
                .setLanguage(locale.language)
                .setScript(locale.script)
                .setRegion(locale.country)
                .build()
                .toLanguageTag()
        } catch (e: Exception) { // an ill-formed part: send nothing rather than a guess
            return null
        }
        return if (tag.isBlank() || tag == "und") null else tag
    }

    /** The device (system) locale as a tag, or null when it cannot be read. Never the app's own language: that is [ui]. */
    fun device(): String? = try {
        tagOf(systemLocales.get()?.firstOrNull())
    } catch (e: Exception) {
        null
    }

    /** The language the app shows now, as the short API tag ("en", "pt", "zh-TW"). */
    fun ui(): String? = try { AppLanguage.current() } catch (e: Exception) { null }
}
