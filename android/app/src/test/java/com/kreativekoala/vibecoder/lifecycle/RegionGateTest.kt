package com.kreativekoala.vibecoder.lifecycle

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RegionGateTest {
    private val eea27 = listOf("AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE")

    @Test fun `every EU member, Iceland, Liechtenstein, Norway, the UK and Switzerland must Allow`() {
        for (c in eea27 + listOf("IS", "LI", "NO", "GB", "CH")) assertTrue(c, RegionGate.requiresAllow(listOf(c)))
    }

    @Test fun `the UK's other code and the Crown dependencies count too`() {
        for (c in listOf("UK", "IM", "JE", "GG")) assertTrue(c, RegionGate.requiresAllow(listOf(c)))
    }

    @Test fun `countries outside them go the notice path`() {
        for (c in listOf("US", "AU", "NZ", "CA", "IN", "JP", "BR", "SG", "AE", "ZA")) assertFalse(c, RegionGate.requiresAllow(listOf(c)))
    }

    @Test fun `case and spaces do not matter`() {
        assertTrue(RegionGate.requiresAllow(listOf(" de ")))
        assertFalse(RegionGate.requiresAllow(listOf("us")))
    }

    @Test fun `no usable signal is treated as inside (fails closed)`() {
        assertTrue(RegionGate.requiresAllow(emptyList()))
        assertTrue(RegionGate.requiresAllow(listOf(null, null, null)))
        assertTrue(RegionGate.requiresAllow(listOf("", " ", "x", "USA", "12")))
    }

    @Test fun `one known outside signal is enough when the others are missing`() {
        assertFalse(RegionGate.requiresAllow(listOf(null, "", "US")))
    }

    @Test fun `any signal inside wins over one outside (SIM, network or locale)`() {
        assertTrue(RegionGate.requiresAllow(listOf("us", null, "DE")))
        assertTrue(RegionGate.requiresAllow(listOf("US", "FR", "US")))
        assertTrue(RegionGate.requiresAllow(listOf("US", "US", "CH")))
    }

    @Test fun `a garbage signal is ignored, not trusted as outside`() {
        assertTrue("only garbage", RegionGate.requiresAllow(listOf("zz9")))
        assertFalse(RegionGate.requiresAllow(listOf("zz9", "US")))
    }
}
