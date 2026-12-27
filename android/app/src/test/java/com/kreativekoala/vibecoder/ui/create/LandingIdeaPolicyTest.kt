package com.kreativekoala.vibecoder.ui.create

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LandingIdeaPolicyTest {
    @Test fun ideaWaitsWhileARecentBuildIsFollowed() {
        assertTrue(LandingIdeaPolicy.buildStillFollowed(1_000_000, 1_000_000 + 9 * 60_000))
        assertFalse(LandingIdeaPolicy.buildStillFollowed(1_000_000, 1_000_000 + 11 * 60_000))
        assertFalse(LandingIdeaPolicy.buildStillFollowed(null, 5))
    }

    @Test fun telegramCardOnlyAfterTheFirstBuild() {
        assertFalse(CreatePromo.showTelegramCard(0))
        assertTrue(CreatePromo.showTelegramCard(1))
    }
}
