package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReferenceImageTest {
    @Test fun small_images_are_not_sampled() {
        assertEquals(1, ReferenceImage.sampleSize(800, 600))
        assertEquals(1, ReferenceImage.sampleSize(1280, 720))
    }

    @Test fun a_12mp_photo_lands_at_or_under_1280() {
        val s = ReferenceImage.sampleSize(4000, 3000)
        assertEquals(4, s)
        assertTrue(4000 / s <= ReferenceImage.MAX_SIDE)
    }

    @Test fun portrait_uses_the_longest_side() {
        assertEquals(4, ReferenceImage.sampleSize(3000, 4000))
    }

    @Test fun just_over_the_cap_halves() {
        assertEquals(2, ReferenceImage.sampleSize(1281, 100))
        assertEquals(2, ReferenceImage.sampleSize(2560, 100))
        // An odd size the decoder may round up still fits.
        assertEquals(4, ReferenceImage.sampleSize(2561, 100))
    }

    @Test fun huge_images_keep_doubling() {
        assertEquals(8, ReferenceImage.sampleSize(9000, 6000))
    }
}
