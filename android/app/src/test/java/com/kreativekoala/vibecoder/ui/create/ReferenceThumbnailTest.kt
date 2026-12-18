package com.kreativekoala.vibecoder.ui.create

import org.junit.Assert.assertEquals
import org.junit.Test

class ReferenceThumbnailTest {
    @Test fun aCameraPhotoIsShrunkToAboutThePreviewHeight() {
        // 120 dp at xxhdpi (3x) is 360 px: 3000 / 8 = 375 stays at or above it.
        assertEquals(8, ReferenceThumbnail.sampleSize(4000, 3000, 360))
        // 120 dp at mdpi is 120 px: 3000 / 16 = 187, 3000 / 32 would be 93.
        assertEquals(16, ReferenceThumbnail.sampleSize(4000, 3000, 120))
    }

    @Test fun aPortraitPhotoUsesItsHeight() {
        assertEquals(8, ReferenceThumbnail.sampleSize(3000, 4000, 360))
    }

    @Test fun aSmallImageIsNotSampled() {
        assertEquals(1, ReferenceThumbnail.sampleSize(400, 300, 360))
        assertEquals(1, ReferenceThumbnail.sampleSize(800, 600, 360))
    }

    @Test fun unknownBoundsFallBackToFullSize() {
        assertEquals(1, ReferenceThumbnail.sampleSize(-1, -1, 360))
        assertEquals(1, ReferenceThumbnail.sampleSize(4000, 3000, 0))
    }
}
