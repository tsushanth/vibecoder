package com.kreativekoala.vibecoder.ui

import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.kreativekoala.vibecoder.ui.preview.UrlWebViewComposable
import com.kreativekoala.vibecoder.ui.preview.WebViewComposable
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.File
import kotlin.math.abs

/**
 * Viewport units in the two preview views: an app sized in vh must fill the view it is shown in, and follow the view when its
 * size changes. Run it with the network off.
 */
@RunWith(AndroidJUnit4::class)
class PreviewViewportDeviceTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    /** What the screen around the preview takes: growing it is what a keyboard or an opened tweak bar does to the view. */
    private var below by mutableStateOf(0.dp)

    private fun page(viewport: Boolean) = """<!doctype html><html><head>
        ${if (viewport) """<meta name="viewport" content="width=device-width,initial-scale=1">""" else ""}
        <style>html,body{margin:0;height:100%} div{position:absolute;top:0;left:0}
        #full{height:100vh;width:100vw} #half{height:50vh} #percent{height:100%} #tall{height:300vh;width:1px}</style></head>
        <body><div id="full"></div><div id="half"></div><div id="percent"></div><div id="tall"></div><script>
        window.measure = () => {
          const h = (id) => document.getElementById(id).offsetHeight;
          return { inner: window.innerHeight, innerW: window.innerWidth, vh: h('full'), half: h('half'),
                   vw: document.getElementById('full').offsetWidth, percent: h('percent'), tall: h('tall') };
        };
        window.onload = () => { document.title = 'ready'; };
        </script></body></html>"""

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

    private fun awaitReady(view: WebView) {
        rule.waitUntil(20_000) {
            var title = ""
            rule.runOnUiThread { title = view.title.orEmpty() }
            title == "ready"
        }
    }

    private fun measure(view: WebView): JSONObject {
        rule.waitForIdle()
        Thread.sleep(1_000) // the page lays out after the view does
        var value: String? = null
        rule.runOnUiThread { view.evaluateJavascript("measure()") { value = it } }
        rule.waitUntil(10_000) { value != null }
        return JSONObject(value!!)
    }

    private fun assertFills(m: JSONObject, what: String) {
        android.util.Log.i("PreviewViewport", "$what $m")
        println("PreviewViewport $what $m")
        val inner = m.getInt("inner")
        fun near(key: String, expected: Int) =
            assertTrue("$what: $key should be about $expected in $m", abs(m.getInt(key) - expected) <= 2)
        assertTrue("$what: the window has no height: $m", inner > 100)
        near("vh", inner)
        near("half", inner / 2)
        near("percent", inner)
        near("tall", inner * 3)
        near("vw", m.getInt("innerW"))
    }

    private fun fillsAndFollows(view: WebView, what: String) {
        awaitReady(view)
        val first = measure(view)
        assertFills(first, what)
        rule.runOnUiThread { below = 250.dp }
        val smaller = measure(view)
        assertFills(smaller, "$what, made shorter")
        assertTrue("$what did not shrink: $first then $smaller", smaller.getInt("inner") < first.getInt("inner"))
        rule.runOnUiThread { below = 0.dp }
        assertFills(measure(view), "$what, tall again")
    }

    private fun showBundle(viewport: Boolean) {
        val dir = File(rule.activity.cacheDir, "viewport-test-$viewport").apply { mkdirs() }
        File(dir, "index.html").writeText(page(viewport))
        rule.setContent {
            Column(Modifier.fillMaxSize()) {
                WebViewComposable(bundleDir = dir, modifier = Modifier.fillMaxWidth().weight(1f))
                Spacer(Modifier.height(below))
            }
        }
    }

    private fun showHosted(viewport: Boolean): WebView {
        val home = "https://probe.preview.invalid/"
        rule.setContent {
            Column(Modifier.fillMaxSize()) {
                UrlWebViewComposable(url = home, modifier = Modifier.fillMaxWidth().weight(1f))
                Spacer(Modifier.height(below))
            }
        }
        val view = webView()
        rule.runOnUiThread {
            view.stopLoading()
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    WebResourceResponse("text/html", "utf-8", ByteArrayInputStream(page(viewport).toByteArray()))
            }
            view.loadUrl(home)
        }
        return view
    }

    @Test
    fun aBundlePreviewHasAViewportHeight() {
        showBundle(viewport = true)
        fillsAndFollows(webView(), "bundle")
    }

    @Test
    fun aBundlePreviewWithoutAViewportTagHasAViewportHeight() {
        showBundle(viewport = false)
        fillsAndFollows(webView(), "bundle without viewport tag")
    }

    @Test
    fun aHostedPreviewHasAViewportHeight() {
        fillsAndFollows(showHosted(viewport = true), "hosted")
    }

    @Test
    fun aHostedPreviewWithoutAViewportTagHasAViewportHeight() {
        fillsAndFollows(showHosted(viewport = false), "hosted without viewport tag")
    }
}
