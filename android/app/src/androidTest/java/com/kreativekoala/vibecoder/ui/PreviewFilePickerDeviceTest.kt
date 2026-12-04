package com.kreativekoala.vibecoder.ui

import android.app.Activity
import android.app.Instrumentation
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import com.kreativekoala.vibecoder.ui.preview.UrlWebViewComposable
import com.kreativekoala.vibecoder.ui.preview.WebViewComposable
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.File
import java.util.Collections

/**
 * File inputs of a previewed app, in the real web views, with the system picker replaced by a stand-in that hands back what the
 * test says. A hostile picker's answers must not reach the page. Everything here is made up. Run it with the network off.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class PreviewFilePickerDeviceTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext

    private val asked = Collections.synchronizedList(mutableListOf<Intent>())
    @Volatile private var next = Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)

    private val picker = object : Instrumentation.ActivityMonitor() {
        override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
            if (intent.action != Intent.ACTION_GET_CONTENT) return null
            asked.add(Intent(intent))
            return next
        }
    }
    private val made = mutableListOf<Uri>()

    @Before fun standIn() = instrumentation.addMonitor(picker)

    @After fun cleanUp() {
        instrumentation.removeMonitor(picker)
        made.forEach { context.contentResolver.delete(it, null, null) }
    }

    // sized in pixels: in these views, as the app creates them, viewport units come out as zero
    private val page = """<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>
        <input type="file" id="f" style="position:fixed;left:0;top:0;width:100%;height:2000px;background:#fff">
        <script>
          const f = document.getElementById('f');
          let n = 0;
          f.addEventListener('change', async () => {
            const read = [];
            for (const file of f.files) { try { read.push(await file.text()); } catch (e) { read.push('unreadable'); } }
            document.title = JSON.stringify({ n: ++n, read: read });
          });
          // an app trying for a file with nobody touching it
          f.click();
          setTimeout(() => f.click(), 100);
          if (window.showOpenFilePicker) window.showOpenFilePicker().catch(() => {});
          setTimeout(() => { document.title = 'ready'; }, 400);
        </script></body></html>"""

    /** A file of another provider's (the media store), as a picker would hand it back. */
    private fun sharedFile(text: String): Uri {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, "vb-test-${System.nanoTime()}.txt")
            put(MediaStore.MediaColumns.MIME_TYPE, "text/plain")
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        }
        val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
        context.contentResolver.openOutputStream(uri)!!.use { it.write(text.toByteArray()) }
        made.add(uri)
        return uri
    }

    private fun privateFile() = File(context.filesDir, "picker-probe.txt").apply { writeText(SECRET) }

    private fun ownProviderUri(): Uri {
        val file = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "picker-probe.txt").apply { writeText(SECRET) }
        return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    }

    private fun findWebView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { findWebView(view.getChildAt(it)) }
        else -> null
    }

    private fun webView(): WebView {
        var found: WebView? = null
        rule.waitUntil(15_000) {
            rule.runOnUiThread { found = findWebView(rule.activity.window.decorView) }
            found != null
        }
        return found!!
    }

    private fun title(view: WebView): String {
        var title = ""
        rule.runOnUiThread { title = view.title.orEmpty() }
        return title
    }

    private fun awaitTitle(view: WebView, what: (String) -> Boolean): String {
        rule.waitUntil(20_000) { what(title(view)) }
        return title(view)
    }

    private fun tap(view: WebView) {
        val at = IntArray(2)
        var x = 0f
        var y = 0f
        rule.runOnUiThread {
            view.getLocationOnScreen(at)
            x = at[0] + view.width / 2f
            y = at[1] + view.height / 2f
        }
        // a finger's tap, as the system delivers it: only that lets a page open a chooser
        val shell = instrumentation.uiAutomation.executeShellCommand("input tap ${x.toInt()} ${y.toInt()}")
        ParcelFileDescriptor.AutoCloseInputStream(shell).use { it.readBytes() } // returns once the tap is done
    }

    /** Taps the input and waits for the picker to be asked for. */
    private fun tapForPicker(view: WebView) {
        val before = asked.size
        Thread.sleep(700) // the web view ignores a tap that follows the last answer too closely
        tap(view)
        rule.waitUntil(10_000) { asked.size > before }
    }

    private fun answer(uri: Uri?, code: Int = Activity.RESULT_OK) {
        next = Instrumentation.ActivityResult(code, uri?.let { Intent().setData(it) })
    }

    private fun filesOnInput(view: WebView): String {
        var value: String? = null
        rule.runOnUiThread { view.evaluateJavascript("document.getElementById('f').files.length") { value = it } }
        rule.waitUntil(10_000) { value != null }
        return value!!
    }

    private fun pickingBehaves(view: WebView) {
        // no tap, no picker: the page's own tries as it loaded, and one more now
        rule.runOnUiThread { view.evaluateJavascript("document.getElementById('f').click()", null) }
        Thread.sleep(1_500)
        assertEquals("a script opened the picker without a tap", 0, asked.size)

        // cancel: nothing arrives, and the input can be used again
        answer(null, Activity.RESULT_CANCELED)
        tapForPicker(view)
        Thread.sleep(1_000)
        assertEquals("0", filesOnInput(view))
        assertEquals("ready", title(view))

        // a hostile picker: this app's private file, then this app's own provider
        for (bad in listOf(Uri.fromFile(privateFile()), ownProviderUri(), Uri.parse("content://0@${context.packageName}.fileprovider/downloads/picker-probe.txt"))) {
            answer(bad)
            tapForPicker(view)
            Thread.sleep(1_000)
            assertEquals("$bad reached the page: ${title(view)}", "0", filesOnInput(view))
            assertEquals("ready", title(view))
        }

        // what the person picked arrives, readable
        answer(sharedFile(PICKED))
        tapForPicker(view)
        val result = JSONObject(awaitTitle(view) { it.startsWith("{") })
        assertEquals(PICKED, result.getJSONArray("read").getString(0))
        assertEquals(1, result.getJSONArray("read").length())

        assertEquals(Intent.ACTION_GET_CONTENT, asked.last().action)
        assertEquals("*/*", asked.last().type)
    }

    @Test
    fun aBundlePreviewGetsOnlyWhatWasPicked() {
        val dir = File(context.cacheDir, "picker-test").apply { mkdirs() }
        File(dir, "index.html").writeText(page)
        rule.setContent { WebViewComposable(bundleDir = dir, modifier = Modifier.fillMaxSize()) }
        val view = webView()
        awaitTitle(view) { it == "ready" }
        pickingBehaves(view)
    }

    @Test
    fun aHostedPreviewGetsOnlyWhatWasPickedAndOtherSitesGetNoPicker() {
        val home = "https://probe.preview.invalid/"
        rule.setContent { UrlWebViewComposable(url = home, modifier = Modifier.fillMaxSize()) }
        val view = webView()
        rule.runOnUiThread {
            view.stopLoading()
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    WebResourceResponse("text/html", "utf-8", ByteArrayInputStream(page.toByteArray()))
            }
            view.loadUrl(home)
        }
        awaitTitle(view) { it == "ready" }
        pickingBehaves(view)

        // the same page on another host, reached from inside the preview
        val before = asked.size
        rule.runOnUiThread { view.evaluateJavascript("location.href = 'https://elsewhere.preview.invalid/'", null) }
        rule.waitUntil(15_000) {
            var url = ""
            rule.runOnUiThread { url = view.url.orEmpty() }
            url.startsWith("https://elsewhere.") && title(view) == "ready"
        }
        answer(sharedFile(PICKED))
        Thread.sleep(700)
        tap(view)
        Thread.sleep(2_000)
        assertEquals("another site opened the picker", before, asked.size)
        assertEquals("0", filesOnInput(view))
    }

    private companion object {
        const val SECRET = "PROBE-PRIVATE-NOT-REAL-91c4"
        const val PICKED = "picked by the person"
    }
}
