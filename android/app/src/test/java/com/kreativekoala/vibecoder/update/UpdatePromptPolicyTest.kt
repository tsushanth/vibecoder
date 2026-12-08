package com.kreativekoala.vibecoder.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePromptPolicyTest {
    private val day = 24L * 60 * 60 * 1000
    private val now = 1_800_000_000_000L

    private fun ask(
        installerIsPlay: Boolean = true,
        updateAvailable: Boolean = true,
        flexibleAllowed: Boolean = true,
        stalenessDays: Int? = 5,
        versionCode: Int = 93,
        lastPromptedVersion: Int = 0,
        lastPromptedAtMillis: Long = 0L,
        nowMillis: Long = now,
        canInterrupt: Boolean = true,
    ) = UpdatePromptPolicy.shouldPrompt(
        installerIsPlay, updateAvailable, flexibleAllowed, stalenessDays, versionCode,
        lastPromptedVersion, lastPromptedAtMillis, nowMillis, canInterrupt
    )

    @Test fun promptsWhenEveryRulePasses() = assertTrue(ask())

    @Test fun notFromPlayNeverPrompts() = assertFalse(ask(installerIsPlay = false))

    @Test fun noUpdateAvailableNeverPrompts() = assertFalse(ask(updateAvailable = false))

    @Test fun flexibleNotAllowedNeverPrompts() = assertFalse(ask(flexibleAllowed = false))

    @Test fun stalenessUnknownPrompts() = assertTrue(ask(stalenessDays = null))

    @Test fun stalenessBelowTwoDaysWaits() {
        assertFalse(ask(stalenessDays = 0))
        assertFalse(ask(stalenessDays = 1))
    }

    @Test fun stalenessOfTwoDaysOrMorePrompts() {
        assertTrue(ask(stalenessDays = 2))
        assertTrue(ask(stalenessDays = 30))
    }

    @Test fun sameVersionPromptedWithinSevenDaysWaits() {
        assertFalse(ask(lastPromptedVersion = 93, lastPromptedAtMillis = now - 1 * day))
        assertFalse(ask(lastPromptedVersion = 93, lastPromptedAtMillis = now - 7 * day + 1))
    }

    @Test fun sameVersionPromptedSevenDaysAgoPromptsAgain() {
        assertTrue(ask(lastPromptedVersion = 93, lastPromptedAtMillis = now - 7 * day))
        assertTrue(ask(lastPromptedVersion = 93, lastPromptedAtMillis = now - 30 * day))
    }

    @Test fun aNewerVersionIsOfferedEvenIfTheOldOneWasOfferedYesterday() {
        assertTrue(ask(versionCode = 94, lastPromptedVersion = 93, lastPromptedAtMillis = now - 1 * day))
    }

    @Test fun cannotInterruptNeverPrompts() = assertFalse(ask(canInterrupt = false))

    @Test fun canInterruptDefaultsToTrue() {
        assertTrue(UpdatePromptPolicy.shouldPrompt(true, true, true, 5, 93, 0, 0L, now))
    }

    @Test fun onlyTheGooglePlayStoreCountsAsPlayInstaller() {
        assertTrue(UpdatePromptPolicy.isPlayInstaller("com.android.vending"))
        assertFalse(UpdatePromptPolicy.isPlayInstaller(null))
        assertFalse(UpdatePromptPolicy.isPlayInstaller("com.google.android.packageinstaller"))
        assertFalse(UpdatePromptPolicy.isPlayInstaller("adb"))
    }

    @Test fun immediateUpdatesStayOffByDefault() {
        assertFalse(InAppUpdateManager.ALLOW_IMMEDIATE_FOR_HIGH_PRIORITY)
        assertEquals(4, InAppUpdateManager.IMMEDIATE_MIN_PRIORITY)
    }

    @Test fun guardBlocksBeforeTheAppAndDuringBuilds() {
        assertFalse(UpdateInterruptGuard.isQuiet("main", false))
        assertTrue(UpdateInterruptGuard.isQuiet("main", true))
        for (r in listOf("landing", "sign_in", "onboarding", "paywall", "subscriptions", "subscriptions/hard")) assertTrue(r, UpdateInterruptGuard.isQuiet(r, false))
    }

    @Test fun guardBlocksUntilAScreenHasBeenSeen() {
        UpdateInterruptGuard.route = null
        UpdateInterruptGuard.buildRunning = false
        assertFalse(UpdateInterruptGuard.canInterrupt())
        UpdateInterruptGuard.route = "main"
        assertTrue(UpdateInterruptGuard.canInterrupt())
        UpdateInterruptGuard.buildRunning = true
        assertFalse(UpdateInterruptGuard.canInterrupt())
        UpdateInterruptGuard.route = null
        UpdateInterruptGuard.buildRunning = false
    }
}
