package com.kreativekoala.vibecoder.ui

import com.kreativekoala.vibecoder.ui.main.MainChrome
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The main screen's bars while the app preview is open (build 95, #435). */
class MainChromeTest {
    @Test fun thePreviewIsFullScreenOnlyOnTheCreateTabWhileShown() {
        assertTrue(MainChrome.previewFullScreen(previewShown = true, selectedTab = 1))
        assertFalse(MainChrome.previewFullScreen(previewShown = false, selectedTab = 1))
        for (tab in listOf(0, 2, 3)) assertFalse(MainChrome.previewFullScreen(previewShown = true, selectedTab = tab))
    }

    @Test fun theTelegramBannerNeverShowsOnTheCreateTabSoNeverOverThePreview() {
        assertFalse(MainChrome.telegramBannerTabOk(1))
        for (tab in listOf(0, 2, 3)) assertTrue(MainChrome.telegramBannerTabOk(tab))
    }
}
