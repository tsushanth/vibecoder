package com.kreativekoala.vibecoder.ui.preview

import android.webkit.WebViewClient
import org.junit.Assert.assertEquals
import org.junit.Test

class PreviewLoadTrackerTest {
    private val seen = mutableListOf<String?>()
    private val t = PreviewLoadTracker { seen += it }
    private val page = "https://my-app.preview.vibebuild.cc/"

    @Test fun aPageThatFinishesIsOneLoaded() {
        t.onPageStarted(page); t.onPageFinished(page); t.onPageFinished(page)
        assertEquals(listOf<String?>(null), seen)
    }

    @Test fun aMainFrameErrorIsOneFailure_andTheErrorPageThatFollowsIsNotALoad() {
        t.onPageStarted(page)
        t.onMainFrameError(WebViewClient.ERROR_HOST_LOOKUP)
        t.onMainFrameError(WebViewClient.ERROR_CONNECT)
        t.onPageFinished(page)
        assertEquals(listOf<String?>("network"), seen)
    }

    @Test fun httpAndSslFailuresHaveTheirOwnKind() {
        t.onPageStarted(page); t.onMainFrameHttpError(); t.onPageFinished(page)
        t.onPageStarted(page); t.onSslError(); t.onPageFinished(page)
        t.onPageStarted(page); t.onMainFrameError(WebViewClient.ERROR_TIMEOUT)
        t.onPageStarted(page); t.onMainFrameError(WebViewClient.ERROR_UNKNOWN)
        assertEquals(listOf<String?>("http", "ssl", "timeout", "other"), seen)
    }

    @Test fun eachReloadIsItsOwnLoad() {
        repeat(2) { t.onPageStarted(page); t.onPageFinished(page) }
        t.onPageStarted(page); t.onMainFrameError(WebViewClient.ERROR_IO)
        assertEquals(listOf(null, null, "network"), seen)
    }

    @Test fun pagesThatAreNotTheAppAreIgnored() {
        t.onPageStarted("about:blank"); t.onPageFinished("about:blank")
        t.onPageStarted("data:text/html,x"); t.onMainFrameError(WebViewClient.ERROR_UNKNOWN)
        t.onPageFinished(page) // a finish without a start of its own is not counted
        assertEquals(emptyList<String?>(), seen)
    }

    @Test fun everyKindIsOnTheServerList() {
        assertEquals(setOf("network", "timeout", "http", "ssl", "other"), PreviewLoadTracker.FAIL_KINDS)
    }
}
