package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Ported from ScribeAI's WinbackOfferTest, plus the RevenueCat default-option rule. Prices here are test data only. */
class WinbackOfferTest {
    private fun phase(micros: Long, period: String, price: String = "") = WinbackOffer.Phase(micros, period, price)
    private val base = WinbackOffer.Candidate("monthly", emptyList(), listOf(phase(9_990_000, "P1M", "P9")))
    private val trial = WinbackOffer.Candidate("monthly:trial3", emptyList(), listOf(phase(0, "P3D"), phase(9_990_000, "P1M", "P9")))
    private val winback = WinbackOffer.Candidate("monthly:winback14", listOf("winback14"), listOf(phase(0, "P14D"), phase(9_990_000, "P1M", "P9")))

    @Test fun `picked by tag wherever Google Play puts it`() {
        val want = WinbackOffer.Terms(14, "P9", "monthly:winback14")
        assertEquals(want, WinbackOffer.pick(listOf(winback, trial, base)))
        assertEquals(want, WinbackOffer.pick(listOf(base, trial, winback)))
    }

    @Test fun `the normal paywall never gets the win-back offer`() {
        assertEquals(listOf(trial, base), WinbackOffer.standard(listOf(winback, trial, base)))
        // RevenueCat's default prefers the longest free trial, which is the win-back offer: the normal purchase picks the trial instead.
        assertEquals("monthly:trial3", WinbackOffer.standardOptionId(listOf(base, trial, winback), "monthly:winback14"))
        assertEquals("monthly", WinbackOffer.standardOptionId(listOf(base, winback), "monthly:winback14"))
        assertEquals(3, WinbackOffer.standardFreeDays(listOf(base, trial, winback), "monthly:winback14"))
        assertNull(WinbackOffer.standardFreeDays(listOf(base, winback), "monthly:winback14"))
        // Only the win-back offer: no option, so no purchase rather than the win-back offer.
        assertNull(WinbackOffer.standardOptionId(listOf(winback), "monthly:winback14"))
    }

    @Test fun `a default that is not the win-back offer is kept`() {
        assertEquals("monthly", WinbackOffer.standardOptionId(listOf(base, trial, winback), "monthly"))
        assertEquals("monthly:trial3", WinbackOffer.standardOptionId(listOf(base, trial), "monthly:trial3"))
    }

    @Test fun `RevenueCat's ignore tag is skipped too`() {
        val ignored = trial.copy(id = "monthly:ignored", tags = listOf(WinbackOffer.RC_IGNORE_TAG))
        assertEquals("monthly", WinbackOffer.standardOptionId(listOf(ignored, base, winback), "monthly:winback14"))
    }

    @Test fun `no offer when Google Play did not return it or its phases are not free then monthly`() {
        assertNull(WinbackOffer.pick(listOf(trial, base)))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(phase(1, "P14D"), phase(9_990_000, "P1M"))))))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(phase(0, "P14D"), phase(49_990_000, "P1Y"))))))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(phase(0, "P14D"))))))
        assertNull(WinbackOffer.pick(listOf(trial.copy(tags = listOf("retention")))))
    }

    @Test fun `eligible only for a successful answer with our tag`() {
        assertTrue(WinbackOffer.isEligible(true, true, "winback14"))
        assertFalse(WinbackOffer.isEligible(true, false, "winback14"))
        assertFalse(WinbackOffer.isEligible(false, true, "winback14"))
        assertFalse(WinbackOffer.isEligible(true, true, "other"))
        assertFalse(WinbackOffer.isEligible(null, null, null))
    }

    @Test fun `periods`() {
        assertEquals(14, WinbackOffer.periodToDays("P14D"))
        assertEquals(14, WinbackOffer.periodToDays("P2W"))
        assertNull(WinbackOffer.periodToDays("P"))
        assertNull(WinbackOffer.periodToDays("14D"))
    }

    private val mainJava = listOf(File("src/main/java"), File("app/src/main/java")).first { it.exists() }

    /** Every purchase goes through PlayOffers, so no code builds PurchaseParams from a Package (RevenueCat's default option) on its own. */
    @Test fun `no purchase bypasses PlayOffers`() {
        val offenders = mainJava.walkTopDown().filter { it.extension == "kt" && it.name != "PlayOffers.kt" }
            .filter { f -> f.readText().contains("PurchaseParams.Builder(") }.map { it.name }.toList()
        assertEquals(emptyList<String>(), offenders)
    }

    /** Prices come from Google Play at runtime: no currency amount in the new strings. */
    @Test fun `no price written in the new strings`() {
        val res = listOf(File("src/main/res"), File("app/src/main/res")).first { it.exists() }
        val money = Regex("""[$€£¥₹]\s?\d|\d+[.,]\d{2}\s?(USD|EUR|€|\$)""")
        val offenders = res.listFiles().orEmpty().filter { it.name.startsWith("values") }
            .map { File(it, "strings_autopilot_pro.xml") }.filter { it.exists() && money.containsMatchIn(it.readText()) }.map { it.parentFile.name }
        assertEquals(emptyList<String>(), offenders)
    }
}
