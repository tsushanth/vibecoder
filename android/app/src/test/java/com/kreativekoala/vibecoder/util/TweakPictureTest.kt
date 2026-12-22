package com.kreativekoala.vibecoder.util

import org.junit.Assert.*
import org.junit.Test

class TweakPictureTest {
    private fun bytes(vararg b: Int) = ByteArray(b.size) { b[it].toByte() }

    @Test fun readsOnlyPicturesTheBuilderTakes() {
        assertNull(TweakPicture.problem(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)))
        assertNull(TweakPicture.problem(bytes(0xff, 0xd8, 0xff, 0xe0)))
        assertNull(TweakPicture.problem("GIF89a...".toByteArray()))
        assertNull(TweakPicture.problem("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ".toByteArray(Charsets.ISO_8859_1)))
        assertEquals(TweakPicture.Problem.TYPE, TweakPicture.problem("<svg></svg>".toByteArray()))
        assertEquals(TweakPicture.Problem.SIZE, TweakPicture.problem(ByteArray(TweakPicture.MAX_BYTES + 1)))
    }

    @Test fun takeHandsThePictureToOneChangeOnly() {
        TweakPicture.set("iVBOR")
        assertEquals("iVBOR", TweakPicture.pending.value)
        assertEquals("iVBOR", TweakPicture.take())
        assertNull(TweakPicture.take())
        TweakPicture.set("")
        assertNull(TweakPicture.pending.value)
    }
}
