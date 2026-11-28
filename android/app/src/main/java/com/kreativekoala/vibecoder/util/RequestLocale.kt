package com.kreativekoala.vibecoder.util

import android.content.res.Resources
import androidx.core.os.ConfigurationCompat
import java.util.Locale

/**
 * The language fields the app adds to signup / session / project-create requests, so the backend can tell which languages and
 * regions people come from. Both are optional on the wire (old backends ignore unknown fields, old apps do not send them):
 *  - `locale`: the device locale as a BCP-47 tag ("pt-BR", "zh-Hant-TW"), from Locale.toLanguageTag. Region is part of the tag; no
 *    location permission or SDK is involved, it is the language setting the person already chose in Android.
 *  - `uiLanguage`: the language the app is showing ([AppLanguage.current], which follows the in-app picker), so a person who runs
 *    a Russian phone with the app set to English is told apart from one who runs it in Russian.
 * Never any text, name or prompt.
 */
object RequestLocale {
    /** BCP-47 allows longer tags, but anything this long is not a language setting. */
    private const val MAX_TAG_LENGTH = 35

    /** The BCP-47 tag for [locale], or null when there is none worth sending (missing, "und", oversized). */
    fun tagOf(locale: Locale?): String? {
        if (locale == null) return null
        val tag = try { locale.toLanguageTag() } catch (e: Exception) { return null }
        if (tag.isBlank() || tag == "und" || tag.length > MAX_TAG_LENGTH) return null
        return tag
    }

    /**
     * The device (system) locale. System resources are used on purpose: the in-app language picker changes Locale.getDefault()
     * for this app, which would hide what the phone is actually set to. Falls back to the default locale only when the system
     * resources cannot be read (JVM unit tests).
     */
    fun device(): String? {
        val system = try {
            val list = ConfigurationCompat.getLocales(Resources.getSystem().configuration)
            if (list.isEmpty) null else list.get(0)
        } catch (e: Exception) {
            null
        }
        return tagOf(system ?: try { Locale.getDefault() } catch (e: Exception) { null })
    }

    /** The language the app shows now, as the short API tag ("en", "pt", "zh-TW"). */
    fun ui(): String? = try { AppLanguage.current() } catch (e: Exception) { null }
}
