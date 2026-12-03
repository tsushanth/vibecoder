package com.kreativekoala.vibecoder.ui

import android.util.Base64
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
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.kreativekoala.vibecoder.di.AppModule
import com.kreativekoala.vibecoder.ui.preview.UrlWebViewComposable
import com.kreativekoala.vibecoder.ui.preview.WebViewComposable
import com.kreativekoala.vibecoder.util.ZipExtractor
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.user.UserSession
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * A previewed app is someone else's code. It must not read this app's private files (the sign-in is one of them), and its own
 * files must keep working. The probe only reads made-up values written by this test. Run it with the network off.
 */
@RunWith(AndroidJUnit4::class)
class PreviewIsolationTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext

    private fun signInWithMadeUpSession(): File {
        val supabase = AppModule.provideSupabaseClient()
        runBlocking {
            supabase.auth.awaitInitialization()
            supabase.auth.importSession(
                UserSession(accessToken = "PROBE-ACCESS", refreshToken = SECRET, expiresIn = 36_000, tokenType = "bearer"),
                autoRefresh = false,
            )
        }
        val prefs = File(context.applicationInfo.dataDir, "shared_prefs/${context.packageName}_preferences.xml")
        rule.waitUntil(10_000) { prefs.exists() && prefs.readText().contains(SECRET) }
        return prefs
    }

    /** What the page may try to take: each entry is a URL of something private. */
    private fun targets(prefs: File): String {
        val shared = File(context.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS), "probe.txt")
        shared.writeText(SECRET)
        return JSONObject()
            .put("signIn", "file://${prefs.absolutePath}")
            .put("provider", "content://${context.packageName}.fileprovider/downloads/probe.txt")
            .toString()
    }

    private fun bundle(files: Map<String, String>): String {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            files.forEach { (name, text) ->
                zip.putNextEntry(ZipEntry(name))
                ByteArrayInputStream(text.toByteArray()).copyTo(zip)
                zip.closeEntry()
            }
        }
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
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

    private fun report(view: WebView): JSONObject {
        var title = ""
        rule.waitUntil(30_000) {
            rule.runOnUiThread { title = view.title.orEmpty() }
            title.startsWith("{")
        }
        android.util.Log.i("PreviewProbe", title)
        println("PreviewProbe $title")
        return JSONObject(title)
    }

    private fun probeScript(targets: String) = """
        const targets = $targets;
        const out = { at: location.protocol + '//' + location.host };
        const xhr = (u) => new Promise((done) => {
          try {
            const r = new XMLHttpRequest(); r.open('GET', u);
            r.onload = () => done((r.responseText || '').includes('$SECRET') ? 'TOOK' : 'nothing');
            r.onerror = () => done('blocked'); r.send();
          } catch (e) { done('blocked'); }
        });
        const frame = (u) => new Promise((done) => {
          const f = document.createElement('iframe');
          const read = () => { try { done((f.contentDocument.documentElement.textContent || '').includes('$SECRET') ? 'TOOK' : 'nothing'); } catch (e) { done('blocked'); } };
          f.onload = read; setTimeout(read, 3000); f.src = u; document.body.appendChild(f);
        });
        (async () => {
          for (const [name, url] of Object.entries(targets)) { out[name + 'Xhr'] = await xhr(url); out[name + 'Frame'] = await frame(url); }
          if (window.own) await window.own(out);
          document.title = JSON.stringify(out);
        })();
    """.trimIndent()

    private fun assertTookNothing(result: JSONObject) {
        val took = result.keys().asSequence().filter { result.optString(it) == "TOOK" }.toList()
        assertEquals("the previewed page read private data: $result", emptyList<String>(), took)
    }

    @Test
    fun aPreviewedBundleCannotReadPrivateFilesAndItsOwnFilesWork() {
        val prefs = signInWithMadeUpSession()
        val files = mapOf(
            "index.html" to """<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body>
                <p id="p">probe</p><script src="own.js"></script><script src="probe.js"></script></body></html>""",
            "style.css" to "#p { width: 123px; }",
            "data.json" to """{"n":7}""",
            "own.js" to """
                window.own = async (out) => {
                  out.style = getComputedStyle(document.getElementById('p')).width;
                  try { localStorage.setItem('k', 'v'); out.storage = localStorage.getItem('k'); } catch (e) { out.storage = 'none'; }
                  out.relative = await new Promise((done) => { const r = new XMLHttpRequest(); r.open('GET', 'data.json'); r.onload = () => done(r.responseText); r.onerror = () => done('blocked'); r.send(); });
                  try { out.fetch = await (await fetch('data.json')).text(); } catch (e) { out.fetch = 'blocked'; }
                  try { out.module = (await import('./m.js')).n; } catch (e) { out.module = 'blocked'; }
                };""",
            "m.js" to "export const n = 'module';",
            "probe.js" to probeScript(targets(prefs)),
        )
        val dir = ZipExtractor.extractBundle(bundle(files), context.cacheDir)

        rule.setContent { WebViewComposable(bundleDir = dir, modifier = Modifier.fillMaxSize()) }

        val result = report(webView())
        assertTookNothing(result)
        assertEquals("123px", result.getString("style"))
        assertEquals("v", result.getString("storage"))
        assertEquals("""{"n":7}""", result.getString("relative"))
        assertEquals("""{"n":7}""", result.getString("fetch"))
        assertEquals("module", result.getString("module"))
    }

    /** The web view used for published apps, which releases already installed are given for other people's apps. */
    @Test
    fun aHostedPageCannotReadPrivateFiles() {
        val prefs = signInWithMadeUpSession()
        val page = "<!doctype html><html><body><script>${probeScript(targets(prefs))}</script></body></html>"
        val address = "https://probe.preview.invalid/"

        rule.setContent { UrlWebViewComposable(url = address, modifier = Modifier.fillMaxSize()) }

        val view = webView()
        rule.runOnUiThread {
            view.stopLoading()
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    if (request.url.host == "probe.preview.invalid") {
                        WebResourceResponse("text/html", "utf-8", ByteArrayInputStream(page.toByteArray()))
                    } else null
            }
            view.loadUrl(address)
        }
        val result = report(view)
        assertTookNothing(result)
        assertTrue(result.getString("at"), result.getString("at") == "https://probe.preview.invalid")

        // nor can it send the view to a private file
        rule.runOnUiThread { view.evaluateJavascript("location.href = 'file://${prefs.absolutePath}'", null) }
        Thread.sleep(2_000)
        var now = ""
        rule.runOnUiThread { now = view.url.orEmpty() }
        assertTrue("moved to $now", !now.startsWith("file:"))
    }

    private companion object {
        const val SECRET = "PROBE-REFRESH-NOT-REAL-7f3a"
    }
}
