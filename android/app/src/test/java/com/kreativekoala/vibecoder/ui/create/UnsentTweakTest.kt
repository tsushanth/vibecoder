package com.kreativekoala.vibecoder.ui.create

import android.content.Context
import com.google.gson.Gson
import com.kreativekoala.vibecoder.data.local.UnsentTweak
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.model.ProjectDetailResponse
import io.mockk.every
import io.mockk.mockk
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UnsentTweakTest {
    private val store = FakePrefs()
    private val context = mockk<Context> { every { getSharedPreferences(any(), any()) } returns store }

    @Test fun theWordsStayUntilTheChangeIsSeenToSucceed() {
        UnsentTweak.keep(context, "p1", "add dark mode")
        assertEquals("add dark mode", UnsentTweak.of(context, "p1"))
        assertNull(UnsentTweak.of(context, "p2"))
        UnsentTweak.forget(context, "p1")
        assertNull(UnsentTweak.of(context, "p1"))
    }

    // GET /api/projects/{id} sends camelCase; the published address was read as missing, so a published app was "previewed" by deploying it again
    @Test fun theProjectPageResponseCarriesThePublishedAddress() {
        val r = Gson().fromJson("""{"success":true,"project":{"id":"p","title":"t","publishedUrl":"https://my-app.vibebuild.cc"}}""", ProjectDetailResponse::class.java)
        assertEquals("https://my-app.vibebuild.cc", r.project!!.publishedUrl)
        assertEquals("https://x.vibebuild.cc", Gson().fromJson("""{"id":"p","title":"t","published_url":"https://x.vibebuild.cc"}""", Project::class.java).publishedUrl)
    }
}
