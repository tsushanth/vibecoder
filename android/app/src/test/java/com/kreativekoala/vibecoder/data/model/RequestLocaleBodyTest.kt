package com.kreativekoala.vibecoder.data.model

import com.google.gson.JsonParser
import com.kreativekoala.vibecoder.di.AppModule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The request contract with the backend: an optional `locale` (BCP-47 device locale) and `uiLanguage` (the language the app shows)
 * on register / generate / save. Old backends ignore unknown fields; old apps simply do not send them.
 */
class RequestLocaleBodyTest {
    private val gson = AppModule.provideGson()
    private fun obj(any: Any) = JsonParser.parseString(gson.toJson(any)).asJsonObject

    @Test fun registerCarriesLocaleAndUiLanguage() {
        val o = obj(RegisterRequest("u1", "a@b.c", "A", null, locale = "pt-BR", uiLanguage = "pt"))
        assertEquals("pt-BR", o["locale"].asString)
        assertEquals("pt", o["uiLanguage"].asString)
        assertEquals("u1", o["userId"].asString)
    }

    @Test fun generateCarriesLocaleAndUiLanguage() {
        val o = obj(GenerateRequest(prompt = "a todo app", userId = "u1", locale = "ru-RU", uiLanguage = "ru"))
        assertEquals("ru-RU", o["locale"].asString)
        assertEquals("ru", o["uiLanguage"].asString)
        assertEquals("a todo app", o["prompt"].asString)
    }

    @Test fun saveProjectCarriesLocaleAndUiLanguage() {
        val o = obj(SaveProjectRequest("t", null, "{}", "u1", null, "p", locale = "ar-EG", uiLanguage = "ar"))
        assertEquals("ar-EG", o["locale"].asString)
        assertEquals("ar", o["uiLanguage"].asString)
    }

    @Test fun anAppThatHasNoLocaleSendsNoKeysAtAll() {
        // Gson drops nulls, so the body is byte-for-byte what an old app sent.
        for (o in listOf(
            obj(RegisterRequest("u1", null, null, null)),
            obj(GenerateRequest(prompt = "x", userId = "u1")),
            obj(SaveProjectRequest("t", null, "{}", "u1", null, null)),
        )) {
            assertFalse(o.has("locale"))
            assertFalse(o.has("uiLanguage"))
        }
        assertTrue(obj(RegisterRequest("u1", null, null, null)).keySet() == setOf("userId"))
    }
}
