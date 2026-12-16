package com.kreativekoala.vibecoder.ui.apps.share

import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareLinksTest {
    @Test fun onlyThePublicHttpsAddressIsShared() {
        assertEquals("https://my-app.vibebuild.cc", ShareLinks.shareable("https://my-app.vibebuild.cc"))
        assertEquals("https://my-app.vibebuild.cc", ShareLinks.shareable("https://my-app.vibebuild.cc/"))
        assertEquals("https://my-app.vibebuild.cc", ShareLinks.shareable("https://my-app.vibebuild.cc/?vb_own=1.abc"))
        assertEquals("https://my-app.vibebuild.cc/?x=1", ShareLinks.shareable("https://my-app.vibebuild.cc/?x=1&vb_own=1.abc"))
        for (bad in listOf(null, "", "http://my-app.vibebuild.cc", "javascript:alert(1)", "https://u:p@my-app.vibebuild.cc", "not a url")) {
            assertNull(bad, ShareLinks.shareable(bad))
        }
    }

    @Test fun whatsappAndTelegramLinksAreEncoded() {
        assertEquals("https://wa.me/?text=Check%20out%20my%20app%3A%20https%3A%2F%2Fmy-app.vibebuild.cc",
            ShareLinks.whatsapp("Check out my app: https://my-app.vibebuild.cc"))
        assertEquals("https://t.me/share/url?url=https%3A%2F%2Fmy-app.vibebuild.cc&text=Mira%20mi%20app%20%26%20m%C3%A1s",
            ShareLinks.telegram("https://my-app.vibebuild.cc", "Mira mi app & más"))
    }

    @Test fun qrDecodesBackToTheAddressAndHasAQuietZone() {
        val url = "https://my-app.vibebuild.cc"
        val m = ShareLinks.qrModules(url)
        val n = m.size
        assertTrue(n >= 21 + 2 * ShareLinks.QUIET_ZONE)
        for (i in 0 until n) for (q in 0 until ShareLinks.QUIET_ZONE) {
            assertTrue(!m[q][i] && !m[n - 1 - q][i] && !m[i][q] && !m[i][n - 1 - q])
        }
        // scale up 4x and decode with zxing's reader
        val s = 4
        val px = IntArray(n * s * n * s) { i -> val y = i / (n * s) / s; val x = i % (n * s) / s; if (m[y][x]) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
        val result = QRCodeReader().decode(BinaryBitmap(HybridBinarizer(RGBLuminanceSource(n * s, n * s, px))))
        assertEquals(url, result.text)
    }
}
