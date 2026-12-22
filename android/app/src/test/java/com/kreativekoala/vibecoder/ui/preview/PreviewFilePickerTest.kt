package com.kreativekoala.vibecoder.ui.preview

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebView
import io.mockk.every
import io.mockk.mockk
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The on-device proof is androidTest/PreviewFilePickerDeviceTest; these cover every decision about what reaches a page. */
class PreviewFilePickerTest {

    private val own = "com.kreativekoala.vibecoder"
    private val home = "https://own.preview.vibebuild.invalid/index.html"

    /** Who serves which authority, as the package manager would say. */
    private val providers = mapOf(
        "$own.fileprovider" to own,
        "com.facebook.app.SomeProvider1" to own, // a library's provider inside this app, not named after the package
        "com.android.providers.media.documents" to "com.android.providers.media",
    )

    private fun uri(scheme: String?, authority: String?) = mockk<Uri> {
        every { this@mockk.scheme } returns scheme
        every { this@mockk.authority } returns authority
    }

    private val photo = uri("content", "com.android.providers.media.documents")
    private val privateFile = uri("file", "")
    private val ownProvider = uri("content", "$own.fileprovider")

    private fun answerOf(vararg uris: Uri) = mockk<Intent> {
        if (uris.size == 1) {
            every { clipData } returns null
            every { data } returns uris[0]
        } else {
            val items = uris.map { u -> mockk<ClipData.Item> { every { uri } returns u } }
            every { clipData } returns mockk<ClipData> {
                every { itemCount } returns items.size
                every { getItemAt(any()) } answers { items[firstArg()] }
            }
        }
    }

    private class Input : ValueCallback<Array<Uri>> {
        val answers = mutableListOf<List<Uri>?>()
        override fun onReceiveValue(value: Array<Uri>?) {
            answers.add(value?.toList())
        }
    }

    private var page: String? = home
    private val view = mockk<WebView> { every { url } answers { page } }
    private var opened = 0
    private val client = FilePickerChromeClient(home, own, providers::get) { null }.apply { launch = { opened++ } }

    private fun choose(mode: Int = FileChooserParams.MODE_OPEN): Input {
        val input = Input()
        val params = mockk<FileChooserParams> {
            every { this@mockk.mode } returns mode
            every { acceptTypes } returns arrayOf("")
        }
        assertTrue(client.onShowFileChooser(view, input, params))
        return input
    }

    @Test fun thePickedFileReachesThePage() {
        val input = choose()
        assertEquals(1, opened)
        assertEquals(emptyList<List<Uri>?>(), input.answers)
        client.picked(Activity.RESULT_OK, answerOf(photo))
        assertEquals(listOf(listOf(photo)), input.answers)
    }

    @Test fun cancelAnswersWithNothingAndTheNextInputStillWorks() {
        val first = choose()
        client.picked(Activity.RESULT_CANCELED, null)
        assertEquals(listOf(null), first.answers)
        val second = choose()
        client.picked(Activity.RESULT_OK, answerOf(photo))
        assertEquals(listOf(listOf(photo)), second.answers)
        assertEquals(1, first.answers.size)
    }

    @Test fun aCancelledResultIsIgnoredEvenIfItCarriesAFile() {
        val input = choose()
        client.picked(Activity.RESULT_CANCELED, answerOf(photo))
        assertEquals(listOf(null), input.answers)
    }

    @Test fun aPickerCannotHandBackThisAppsOwnFiles() {
        for (bad in listOf(
            privateFile, ownProvider, uri("content", "0@$own.fileprovider"), uri("content", "$own.anything-else"),
            uri("content", "com.facebook.app.SomeProvider1"), uri("content", null), uri(null, null), uri("android.resource", own),
        )) {
            val input = choose()
            client.picked(Activity.RESULT_OK, answerOf(bad))
            assertEquals("${bad.scheme}://${bad.authority}", listOf(null), input.answers)
        }
    }

    @Test fun amongSeveralOnlyTheAllowedOnesPass() {
        val other = uri("content", "com.example.gallery.provider")
        val input = choose(FileChooserParams.MODE_OPEN_MULTIPLE)
        client.picked(Activity.RESULT_OK, answerOf(privateFile, photo, ownProvider, other))
        assertEquals(listOf(listOf(photo, other)), input.answers)
    }

    @Test fun aSingleFileInputGetsAtMostOne() {
        val input = choose()
        client.picked(Activity.RESULT_OK, answerOf(photo, uri("content", "com.example.gallery.provider")))
        assertEquals(listOf(listOf(photo)), input.answers)
    }

    @Test fun onlyTheAppsOwnPagesOpenThePicker() {
        for (elsewhere in listOf("https://other.example/", "about:blank", "data:text/html,x", null)) {
            page = elsewhere
            assertEquals("$elsewhere", listOf(null), choose().answers)
        }
        assertEquals(0, opened)
    }

    @Test fun aPageThatLeftWhileThePickerWasOpenGetsNothing() {
        val input = choose()
        page = "https://other.example/"
        client.picked(Activity.RESULT_OK, answerOf(photo))
        assertEquals(listOf(null), input.answers)
    }

    @Test fun anythingButOpeningFilesIsRefused() {
        assertEquals(listOf(null), choose(FileChooserParams.MODE_SAVE).answers)
        assertEquals(0, opened)
    }

    @Test fun noPickerOnThePhoneAnswersWithNothing() {
        client.launch = { throw IllegalStateException("nothing handles it") }
        assertEquals(listOf(null), choose().answers)
    }

    @Test fun noInputIsLeftWaiting() {
        val first = choose()
        val second = choose()
        assertEquals(listOf(null), first.answers)
        client.abandon()
        assertEquals(listOf(null), second.answers)
        client.picked(Activity.RESULT_OK, answerOf(photo)) // late answer: nobody to give it to
        client.abandon()
        assertEquals(1, first.answers.size)
        assertEquals(1, second.answers.size)
    }

    @Test fun cameraMicrophoneAndLocationAreLeftAsTheWebViewHasThem() {
        val overridden = FilePickerChromeClient::class.java.declaredMethods.map { it.name }
        assertFalse(overridden.any { it.startsWith("onPermissionRequest") || it.startsWith("onGeolocation") })
    }

    @Test fun ownPageMeansSameHttpsHostAndPort() {
        val site = "https://my-app.vibebuild.cc"
        for (ok in listOf("https://my-app.vibebuild.cc/", "HTTPS://My-App.VibeBuild.cc:443/a/b?c#d", "https://my-app.vibebuild.cc?x=1")) {
            assertTrue(ok, isOwnPage(site, ok))
        }
        for (no in listOf(
            "http://my-app.vibebuild.cc/", "https://my-app.vibebuild.cc:8443/", "https://other.vibebuild.cc/", "https://vibebuild.cc/",
            "https://my-app.vibebuild.cc.evil.example/", "https://my-app.vibebuild.cc@evil.example/", "https://evil.example/https://my-app.vibebuild.cc/",
            "https://evil.example\\@my-app.vibebuild.cc/", "blob:https://my-app.vibebuild.cc/x", "about:blank", "file:///sdcard/a.html", "", null,
        )) {
            assertFalse("$no", isOwnPage(site, no))
        }
        assertFalse(isOwnPage("http://plain.example/", "http://plain.example/"))
        assertFalse(isOwnPage("", ""))
    }

    @Test fun visualEditLinesComeOnlyFromTheAppsPage() {
        val site = "https://my-app.vibebuild.cc/index.html"
        // the Select script runs through evaluateJavascript, so its lines have no source: the view's own address decides
        assertTrue(isPickFromOwnPage(site, "", "https://my-app.vibebuild.cc/index.html"))
        assertTrue(isPickFromOwnPage(site, null, "https://my-app.vibebuild.cc/#/list"))
        assertFalse(isPickFromOwnPage(site, "", "https://evil.example/"))
        assertFalse(isPickFromOwnPage(site, "", null))
        // a line that names its source must be on the app's host, whatever the view shows
        assertTrue(isPickFromOwnPage(site, "https://my-app.vibebuild.cc/app.js", "https://my-app.vibebuild.cc/"))
        assertFalse(isPickFromOwnPage(site, "https://evil.example/frame.js", "https://my-app.vibebuild.cc/"))
    }

    @Test fun acceptListsBecomeMimeTypes() {
        val known = mapOf("pdf" to "application/pdf", "csv" to "text/comma-separated-values")
        fun types(vararg accept: String) = pickerTypes(arrayOf(*accept), known::get)
        assertEquals(listOf("*/*"), pickerTypes(null, known::get))
        assertEquals(listOf("*/*"), types(""))
        assertEquals(listOf("image/*"), types("image/*"))
        assertEquals(listOf("application/pdf", "text/comma-separated-values"), types(".PDF, .csv", ".pdf"))
        assertEquals(listOf("*/*"), types("image/png", ".unknown"))
        assertEquals(listOf("*/*"), types("pictures"))
    }
}
