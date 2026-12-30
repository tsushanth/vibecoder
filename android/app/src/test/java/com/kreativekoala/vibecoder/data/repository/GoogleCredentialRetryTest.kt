package com.kreativekoala.vibecoder.data.repository

import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GoogleCredentialRetryTest {

    @Test
    fun `first answer is used when it works`() = runBlocking {
        var id = 0; var button = 0
        val r = GoogleCredentialRetry.get({ id++; "token" }, { button++; "button" }, wait = {})
        assertEquals("token", r)
        assertEquals(1, id); assertEquals(0, button)
    }

    @Test
    fun `no credential on the first tap after install is asked again and works`() = runBlocking {
        var id = 0; var waited = 0L
        val r = GoogleCredentialRetry.get(
            { id++; if (id == 1) throw NoCredentialException() else "token" },
            { fail("button flow not needed"); "x" },
            wait = { waited += it }
        )
        assertEquals("token", r)
        assertEquals(2, id)
        assertEquals(GoogleCredentialRetry.RETRY_DELAY_MS, waited)
    }

    @Test
    fun `twice no credential falls back to the Sign in with Google sheet`() = runBlocking {
        var id = 0
        val r = GoogleCredentialRetry.get({ id++; throw NoCredentialException() }, { "button" }, wait = {})
        assertEquals("button", r)
        assertEquals(2, id)
    }

    @Test
    fun `no credential everywhere still reaches the caller so the message shows`() {
        try {
            runBlocking { GoogleCredentialRetry.get<String>({ throw NoCredentialException() }, { throw NoCredentialException() }, wait = {}) }
            fail("expected NoCredentialException")
        } catch (e: NoCredentialException) {
            assertTrue(true)
        }
    }

    @Test
    fun `a cancel is never retried`() {
        var id = 0
        try {
            runBlocking { GoogleCredentialRetry.get<String>({ id++; throw GetCredentialCancellationException() }, { fail("no fallback after cancel"); "x" }, wait = {}) }
            fail("expected cancellation")
        } catch (e: GetCredentialCancellationException) {
            assertEquals(1, id)
        }
    }
}
