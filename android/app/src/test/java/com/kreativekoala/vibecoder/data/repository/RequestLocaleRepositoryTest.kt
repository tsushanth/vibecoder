package com.kreativekoala.vibecoder.data.repository

import com.google.gson.JsonParser
import com.kreativekoala.vibecoder.data.model.RegisterRequest
import com.kreativekoala.vibecoder.data.model.RegisterResponse
import com.kreativekoala.vibecoder.data.model.SaveProjectRequest
import com.kreativekoala.vibecoder.data.model.SaveProjectResponse
import com.kreativekoala.vibecoder.data.remote.SseStreamReader
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.di.AppModule
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.unmockkStatic
import io.github.jan.supabase.auth.auth
import io.mockk.slot
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import com.kreativekoala.vibecoder.util.RequestLocale
import java.util.Locale

/** The repositories put the locale fields on the three requests the backend counts (signup/session, project create, project save). */
class RequestLocaleRepositoryTest {
    private val api = mockk<VibeBuildApi>()
    private val saved = Locale.getDefault()

    // The phone is set to Brazilian Portuguese with an Android 14 numbering-system extension; the app itself runs in English (the picker).
    @Before fun pin() {
        Locale.setDefault(Locale.ENGLISH)
        RequestLocale.systemLocales = RequestLocale.SystemLocales { listOf(Locale.forLanguageTag("pt-BR-u-nu-latn")) }
    }
    @After fun restore() {
        Locale.setDefault(saved)
        RequestLocale.systemLocales = RequestLocale.SystemLocales { null }
        unmockkStatic("io.github.jan.supabase.auth.AuthKt")
    }

    @Test fun registerSendsTheDeviceLocaleAndTheUiLanguage() = runBlocking {
        val body = slot<RegisterRequest>()
        coEvery { api.register(capture(body)) } returns RegisterResponse(true, null)
        AuthRepository(api, mockk(relaxed = true)).register(AuthUser("u1", "a@b.c", "A", null))
        assertEquals("pt-BR", body.captured.locale)
        assertEquals("u1", body.captured.userId)
        assertTrue(body.captured.uiLanguage != null)
    }

    @Test fun saveProjectSendsTheDeviceLocale() = runBlocking {
        val body = slot<SaveProjectRequest>()
        coEvery { api.saveProject(capture(body)) } returns SaveProjectResponse(true, "p1")
        val repo = ProjectRepository(api, mockk(relaxed = true), mockk(relaxed = true), AppModule.provideGson())
        repo.saveProject("t", null, "{}", "u1", null, "prompt")
        assertEquals("pt-BR", body.captured.locale)
    }

    @Test fun generateSendsTheDeviceLocaleInTheStreamBody() {
        val reader = mockk<SseStreamReader>()
        val json = slot<String>()
        every { reader.stream(any(), capture(json), any()) } returns emptyFlow()
        val supabase = mockk<io.github.jan.supabase.SupabaseClient>(relaxed = true)
        // The repository reads the access token through the Supabase Auth plugin; give it a signed-out one.
        mockkStatic("io.github.jan.supabase.auth.AuthKt")
        every { supabase.auth } returns mockk<io.github.jan.supabase.auth.Auth>(relaxed = true)
        ProjectRepository(api, reader, supabase, AppModule.provideGson()).generate("a todo app", "u1")
        val o = JsonParser.parseString(json.captured).asJsonObject
        assertEquals("pt-BR", o["locale"].asString)
        assertEquals("a todo app", o["prompt"].asString)
    }
}
