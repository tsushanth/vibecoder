package com.kreativekoala.vibecoder.ui.preview

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PreviewReloadTest {
    @Test fun onlyANewPressReloads() {
        assertFalse(PreviewReload.isNewPress(0, 0))
        assertTrue(PreviewReload.isNewPress(1, 0))
        // After a change bumped the count once, later recompositions (turning Select on) must not reload the page again.
        assertFalse(PreviewReload.isNewPress(1, 1))
        assertTrue(PreviewReload.isNewPress(2, 1))
    }
}
