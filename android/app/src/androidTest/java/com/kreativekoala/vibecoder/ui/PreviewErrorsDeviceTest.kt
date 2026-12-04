package com.kreativekoala.vibecoder.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.kreativekoala.vibecoder.ui.preview.WebViewComposable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * What a real web view puts on its console when a previewed app throws: the part the unit tests have to assume. Run it with the
 * network off.
 */
@RunWith(AndroidJUnit4::class)
class PreviewErrorsDeviceTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun errorsTheAppThrowsAreReportedAndItsLoggingIsNot() {
        val dir = File(rule.activity.cacheDir, "preview-errors-test").apply { deleteRecursively(); mkdirs() }
        File(dir, "index.html").writeText(
            """<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><script>
            console.error('only logged'); console.warn('Uncaught but a warning');
            Promise.reject(new TypeError('later broke'));
            </script><script src="app.js"></script></body></html>"""
        )
        File(dir, "app.js").writeText("missingThing();")
        val seen = CopyOnWriteArrayList<String>()
        rule.setContent { WebViewComposable(bundleDir = dir, modifier = Modifier.fillMaxSize(), onRuntimeError = { seen.add(it) }) }
        rule.waitUntil(20_000) { seen.size >= 2 }
        Thread.sleep(1_000)
        assertTrue(seen.toString(), seen.any { "missingThing" in it })
        assertTrue(seen.toString(), seen.any { "later broke" in it })
        assertEquals(seen.toString(), 2, seen.size)
    }
}
