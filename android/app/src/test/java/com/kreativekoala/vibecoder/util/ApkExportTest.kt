package com.kreativekoala.vibecoder.util

import com.kreativekoala.vibecoder.data.model.ExportApkRequest
import com.kreativekoala.vibecoder.data.model.ExportApkResponse
import com.google.gson.Gson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkExportTest {
    private fun ok(url: String?) = ExportApkResponse(success = true, downloadUrl = url)

    @Test fun anHttpsLinkIsOpened() {
        val url = "https://abc.supabase.co/storage/v1/object/sign/deployments/_apk-exports/x.apk?token=t&download=App.apk"
        assertEquals(url, ApkExport.downloadLink(ok(url)))
    }

    @Test fun nothingElseIsOpened() {
        for (bad in listOf(null, "", "   ", "http://example.com/a.apk", "file:///sdcard/a.apk", "content://x/a", "javascript:alert(1)", "intent://x#Intent;end",
            "https://", "https://user:pw@example.com/a.apk", "not a url", "https://a.b/" + "x".repeat(4100))) {
            assertNull("[$bad]", ApkExport.downloadLink(ok(bad)))
        }
    }

    @Test fun aFailureAnswerNeverOpensAnything() {
        assertNull(ApkExport.downloadLink(ExportApkResponse(success = false, downloadUrl = "https://a.b/c.apk", error = "x")))
    }

    @Test fun anAnswerWithTheFileInlineHasNoLinkAndIsNotInstalled() {
        // A server with the link switch off answers inline; the app does not write or install it.
        assertNull(ApkExport.downloadLink(ExportApkResponse(success = true, apk = "QQ==")))
    }

    @Test fun theRequestAsksForALinkAndSendsNoBundle() {
        val json = Gson().toJson(ExportApkRequest("u1"))
        assertTrue(json, json.contains("\"delivery\":\"link\""))
        assertFalse(json, json.contains("bundle"))
    }
}
