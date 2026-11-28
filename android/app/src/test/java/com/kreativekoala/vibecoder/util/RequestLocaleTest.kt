package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Locale

class RequestLocaleTest {
    @Test fun sendsTheBcp47TagWithRegionAndScript() {
        assertEquals("pt-BR", RequestLocale.tagOf(Locale.forLanguageTag("pt-BR")))
        assertEquals("zh-Hant-TW", RequestLocale.tagOf(Locale.forLanguageTag("zh-Hant-TW")))
        assertEquals("es-419", RequestLocale.tagOf(Locale.forLanguageTag("es-419")))
        assertEquals("en", RequestLocale.tagOf(Locale.ENGLISH))
    }

    @Test fun usesToLanguageTagNotTheJavaUnderscoreForm() {
        // Locale.toString() would give "en_US"; the contract is BCP-47.
        assertEquals("en-US", RequestLocale.tagOf(Locale.US))
    }

    @Test fun androidLegacyIndonesianCodeIsSentAsTheModernTag() {
        assertEquals("id-ID", RequestLocale.tagOf(Locale("in", "ID")))
    }

    @Test fun anUndeterminedOrMissingLocaleSendsNothing() {
        assertNull(RequestLocale.tagOf(null))
        assertNull(RequestLocale.tagOf(Locale.ROOT))
    }

    @Test fun anOversizedTagSendsNothing() {
        val long = Locale.Builder().setLanguage("en").setRegion("US").setVariant("abcdefgh-abcdefgh-abcdefgh-abcdefgh").build()
        assertNull(RequestLocale.tagOf(long))
    }

    @Test fun deviceNeverThrowsWithoutAndroid() {
        // JVM unit tests have no system Resources; the lookup must fall back, not crash a request.
        RequestLocale.device()
    }
}
