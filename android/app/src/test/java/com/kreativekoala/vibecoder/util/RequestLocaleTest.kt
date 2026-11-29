package com.kreativekoala.vibecoder.util

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Locale

class RequestLocaleTest {
    private val savedDefault = Locale.getDefault()

    @After fun restore() {
        Locale.setDefault(savedDefault)
        RequestLocale.systemLocales = RequestLocale.SystemLocales { null }
    }

    private fun tag(s: String) = RequestLocale.tagOf(Locale.forLanguageTag(s))

    @Test fun sendsTheBcp47TagWithRegionAndScript() {
        assertEquals("pt-BR", tag("pt-BR"))
        assertEquals("zh-Hant-TW", tag("zh-Hant-TW"))
        assertEquals("es-419", tag("es-419"))
        assertEquals("en", RequestLocale.tagOf(Locale.ENGLISH))
    }

    @Test fun usesToLanguageTagNotTheJavaUnderscoreForm() {
        // Locale.toString() would give "en_US"; the contract is BCP-47.
        assertEquals("en-US", RequestLocale.tagOf(Locale.US))
    }

    @Test fun android14RegionalPreferencesAndNumberingSystemsAreDroppedFromTheTag() {
        // These are the tags Android 14+ reports with regional preferences / a numbering system / calendar set. The backend accepts
        // language[-Script][-REGION] only, so the "-u-" extension must not be sent.
        assertEquals("en-US", tag("en-US-u-fw-mon-mu-celsius"))
        assertEquals("ar-EG", tag("ar-EG-u-nu-latn"))
        assertEquals("th-TH", tag("th-TH-u-nu-thai"))
        assertEquals("fa-IR", tag("fa-IR-u-ca-persian-nu-arabext"))
        assertEquals("en-GB", tag("en-GB-u-rg-uszzzz"))
        assertEquals("en-US", tag("en-US-x-lvariant-POSIX"))
    }

    @Test fun variantsAreDropped() {
        assertEquals("ca-ES", tag("ca-ES-valencia"))
        assertEquals("de-DE", tag("de-DE-1996"))
        assertEquals("ja-JP", RequestLocale.tagOf(Locale("ja", "JP", "JP"))) // legacy Japanese-imperial-calendar locale
        assertEquals("sr-Latn-RS", tag("sr-Latn-RS-u-nu-latn"))
    }

    @Test fun androidLegacyIndonesianCodeIsSentAsTheModernTag() {
        assertEquals("id-ID", RequestLocale.tagOf(Locale("in", "ID")))
    }

    @Test fun anUndeterminedOrMissingLocaleSendsNothing() {
        assertNull(RequestLocale.tagOf(null))
        assertNull(RequestLocale.tagOf(Locale.ROOT))
        assertNull(tag("und"))
    }

    @Test fun theDeviceLocaleComesFromTheSystemSourceNotFromTheAppDefault() {
        // The app's own language (the picker) changes Locale.getDefault(); the device locale must come from the system source.
        Locale.setDefault(Locale.forLanguageTag("pt-BR"))
        RequestLocale.systemLocales = RequestLocale.SystemLocales { listOf(Locale.forLanguageTag("ru-RU-u-nu-latn"), Locale.US) }
        assertEquals("ru-RU", RequestLocale.device())
    }

    @Test fun whenTheSystemSourceHasNothingTheDeviceLocaleIsUnknownNotTheAppLanguage() {
        Locale.setDefault(Locale.forLanguageTag("pt-BR"))
        RequestLocale.systemLocales = RequestLocale.SystemLocales { null }
        assertNull(RequestLocale.device())
        RequestLocale.systemLocales = RequestLocale.SystemLocales { emptyList() }
        assertNull(RequestLocale.device())
    }

    @Test fun aThrowingSystemSourceNeverBreaksARequest() {
        RequestLocale.systemLocales = RequestLocale.SystemLocales { throw IllegalStateException("no service") }
        assertNull(RequestLocale.device())
    }

    @Test fun onAndroid13AndLaterTheLocaleManagerIsAskedFirst() {
        val phone = listOf(Locale.forLanguageTag("ru-RU"))
        val resources = listOf(Locale.forLanguageTag("pt-BR")) // what an app-specific language would leave visible
        assertEquals(phone, RequestLocale.pickSystemLocales(33, { phone }, { resources }))
        assertEquals(phone, RequestLocale.pickSystemLocales(34, { phone }, { resources }))
    }

    @Test fun beforeAndroid13AndWhenTheManagerHasNothingTheSystemResourcesAreUsed() {
        val phone = listOf(Locale.forLanguageTag("ru-RU"))
        val resources = listOf(Locale.forLanguageTag("de-DE"))
        assertEquals(resources, RequestLocale.pickSystemLocales(32, { phone }, { resources }))
        assertEquals(resources, RequestLocale.pickSystemLocales(33, { null }, { resources }))
        assertEquals(resources, RequestLocale.pickSystemLocales(33, { emptyList() }, { resources }))
        assertNull(RequestLocale.pickSystemLocales(33, { null }, { null }))
    }
}
