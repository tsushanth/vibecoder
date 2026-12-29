package com.kreativekoala.vibecoder.util

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import org.robolectric.RuntimeEnvironment
import com.kreativekoala.vibecoder.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/** A tap whose target app is missing says so instead of doing nothing or crashing (owner rule 2026-12-29). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class TapFeedbackTest {
    private lateinit var app: Application

    @Before fun setUp() {
        app = RuntimeEnvironment.getApplication()
        // no activity resolves on a bare Robolectric phone: startActivity throws like on a phone without a browser
        shadowOf(app).checkActivities(true)
    }

    @Test fun a_link_with_no_browser_shows_the_no_browser_message_instead_of_crashing() {
        assertFalse(TapFeedback.openUrl(app, "https://example.vibebuild.cc", "test"))
        assertEquals(app.getString(R.string.tap_no_browser), ShadowToast.getTextOfLatestToast())
    }

    @Test fun share_with_no_share_target_says_to_copy_instead() {
        assertFalse(TapFeedback.shareText(app, "look at my app", "Share", "test"))
        assertEquals(app.getString(R.string.tap_no_share), ShadowToast.getTextOfLatestToast())
    }

    @Test fun feedback_mail_with_no_mail_app_shows_the_address() {
        assertFalse(TapFeedback.emailSupport(app, "VibeBuild"))
        val shown = ShadowToast.getTextOfLatestToast()
        assertTrue(shown, shown.contains(TapFeedback.SUPPORT_EMAIL))
    }

    @Test fun the_play_listing_with_no_store_and_no_browser_says_so() {
        assertFalse(PlayStoreLinks.openListing(app))
        assertEquals(app.getString(R.string.tap_no_play_store), ShadowToast.getTextOfLatestToast())
    }

    @Test fun notification_settings_that_cannot_open_give_the_manual_route() {
        assertFalse(TapFeedback.open(app, Intent("android.settings.APP_NOTIFICATION_SETTINGS"), "test", R.string.tap_no_settings))
        assertEquals(app.getString(R.string.tap_no_settings), ShadowToast.getTextOfLatestToast())
    }

    @Test fun a_file_picker_that_is_missing_says_so_instead_of_crashing() {
        assertFalse(TapFeedback.launchPicker(app, "test") { throw ActivityNotFoundException("no documents app") })
        assertEquals(app.getString(R.string.tap_no_file_picker), ShadowToast.getTextOfLatestToast())
    }

    @Test fun a_picker_that_starts_shows_nothing() {
        var launched = false
        assertTrue(TapFeedback.launchPicker(app, "test") { launched = true })
        assertTrue(launched)
        assertNull(ShadowToast.getLatestToast())
    }

    @Test fun a_link_that_opens_shows_no_message() {
        shadowOf(app).checkActivities(false)
        assertTrue(TapFeedback.openUrl(app, "https://example.vibebuild.cc", "test"))
        assertNull(ShadowToast.getLatestToast())
        assertEquals(Intent.ACTION_VIEW, shadowOf(app).nextStartedActivity.action)
    }
}
