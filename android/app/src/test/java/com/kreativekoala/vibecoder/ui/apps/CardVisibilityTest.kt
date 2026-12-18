package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.R
import org.junit.Assert.assertEquals
import org.junit.Test

class CardVisibilityTest {
    @Test fun listedOnExploreIsPublic() {
        assertEquals(CardVisibility.Public, cardVisibility(true, "https://a.vibebuild.cc", null))
        assertEquals(CardVisibility.Public, cardVisibility(true, null, null))
    }

    @Test fun publishedButNotListedIsUnlisted() {
        assertEquals(CardVisibility.Unlisted, cardVisibility(false, "https://a.vibebuild.cc", null))
    }

    @Test fun previewOnlyIsUnlistedBecauseThePreviewLinkOpensForAnyone() {
        assertEquals(CardVisibility.Unlisted, cardVisibility(false, null, "https://prev-1.vibebuild.cc"))
        assertEquals(CardVisibility.Unlisted, cardVisibility(false, "", "https://prev-1.vibebuild.cc"))
    }

    @Test fun noAddressAtAllIsPrivate() {
        assertEquals(CardVisibility.Private, cardVisibility(false, null, null))
        assertEquals(CardVisibility.Private, cardVisibility(false, " ", ""))
    }

    @Test fun labels() {
        assertEquals(R.string.public_label, CardVisibility.Public.label)
        assertEquals(R.string.unlisted_label, CardVisibility.Unlisted.label)
        assertEquals(R.string.private_label, CardVisibility.Private.label)
    }
}
