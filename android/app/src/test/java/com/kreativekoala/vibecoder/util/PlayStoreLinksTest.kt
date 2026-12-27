package com.kreativekoala.vibecoder.util

import org.junit.Assert.assertEquals
import org.junit.Test

class PlayStoreLinksTest {
    @Test fun market_url_points_at_the_app_listing() {
        assertEquals("market://details?id=com.kreativekoala.vibecoder", PlayStoreLinks.marketUrl("com.kreativekoala.vibecoder"))
    }

    @Test fun web_url_is_the_https_fallback_for_the_same_package() {
        assertEquals(
            "https://play.google.com/store/apps/details?id=com.kreativekoala.vibecoder",
            PlayStoreLinks.webUrl("com.kreativekoala.vibecoder")
        )
    }

    @Test fun play_store_app_is_tried_first_then_any_store_then_web() {
        val a = PlayStoreLinks.attempts("com.kreativekoala.vibecoder")
        assertEquals(listOf("com.android.vending", null, null), a.map { it.second })
        assertEquals(PlayStoreLinks.marketUrl("com.kreativekoala.vibecoder"), a[0].first)
        assertEquals(PlayStoreLinks.webUrl("com.kreativekoala.vibecoder"), a[2].first)
    }
}
