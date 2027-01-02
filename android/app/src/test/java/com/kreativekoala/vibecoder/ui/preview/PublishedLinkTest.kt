package com.kreativekoala.vibecoder.ui.preview

import android.app.Application
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.util.TapFeedback
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/** 2.8.24 release check: the blue address on the "Your app is live!" sheet ignored taps. A tap opens it, or says no browser can. */
@RunWith(org.robolectric.RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PublishedLinkTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val url = "https://my-app.vibebuild.cc"

    private fun show() = rule.setContent {
        PublishedLink(url = url, onOpen = { TapFeedback.openUrl(rule.activity, url, "publish_sheet_link") })
    }

    @Test fun tapping_the_address_opens_it_in_the_browser() {
        show()
        rule.onNodeWithText(url).assertHasClickAction().performClick()
        val started = shadowOf(rule.activity).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, started.action)
        assertEquals(url, started.dataString)
    }

    @Test fun with_no_browser_the_tap_says_so() {
        shadowOf(rule.activity.application).checkActivities(true)
        show()
        rule.onNodeWithText(url).performClick()
        assertEquals(rule.activity.getString(R.string.tap_no_browser), ShadowToast.getTextOfLatestToast())
    }
}
