package com.kreativekoala.vibecoder.data.remote

import android.content.Context
import com.kreativekoala.vibecoder.data.model.SseEvent
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.UnknownHostException

/** What the change stream reports when the connection, not the server, ends it. */
class SseTweakStreamTest {
    private val context = mockk<Context>(relaxed = true) { every { getString(any<Int>()) } returns "stream error"; every { getSystemService(any<String>()) } returns null }
    private val server = MockWebServer()

    @Before fun setUp() = server.start()
    @After fun tearDown() = server.shutdown()

    private fun events(response: MockResponse, requireResult: Boolean = true): List<SseEvent> = runBlocking {
        server.enqueue(response)
        SseStreamReader(context).stream(server.url("/t").toString(), "{}", requireResult = requireResult).toList()
    }

    private val status = "data: {\"type\":\"status\",\"phase\":\"apply\"}\n\n"

    @Test fun aConnectionThatBreaksMidStreamIsLost() {
        val last = events(MockResponse().setBody(status.repeat(200)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)).last()
        assertTrue((last as SseEvent.Error).connectionLost)
    }

    @Test fun theEventThatEndsABurstIsNotDroppedWhenTheReaderIsAhead() {
        server.enqueue(MockResponse().setBody(status.repeat(500) + "data: {\"type\":\"result\",\"bundle\":\"B\"}\n\n"))
        val seen = runBlocking {
            val all = mutableListOf<SseEvent>()
            var first = true
            SseStreamReader(context).stream(server.url("/t").toString(), "{}", requireResult = true).collect {
                if (first) { first = false; kotlinx.coroutines.delay(500) }
                all.add(it)
            }
            all
        }
        assertEquals(501, seen.size)
        assertTrue(seen.last() is SseEvent.Result)
    }

    @Test fun aStreamThatEndsWithoutAnAnswerIsLostWhenAnAnswerIsRequired() {
        assertTrue((events(MockResponse().setBody(status)).last() as SseEvent.Error).connectionLost)
        assertTrue(events(MockResponse().setBody(status), requireResult = false).last() is SseEvent.Status)
    }

    @Test fun whatTheServerSaysIsNotALostConnection() {
        val said = events(MockResponse().setBody("data: {\"type\":\"error\",\"error\":\"no\"}\n\n")).single() as SseEvent.Error
        assertFalse(said.connectionLost)
        val refused = events(MockResponse().setResponseCode(429).setBody("{\"error\":\"limit\"}")).single() as SseEvent.Error
        assertFalse(refused.connectionLost)
        assertEquals(1, events(MockResponse().setBody("data: {\"type\":\"result\",\"bundle\":\"B\"}\n\n")).size)
    }

    @Test fun neverReachingTheServerIsNotALostConnection() {
        assertTrue(SseHttpErrors.lostConnection(SocketException("Software caused connection abort")))
        assertTrue(SseHttpErrors.lostConnection(IOException("unexpected end of stream")))
        assertFalse(SseHttpErrors.lostConnection(UnknownHostException("vibecoder-api.fly.dev")))
        assertFalse(SseHttpErrors.lostConnection(ConnectException("refused")))
        assertFalse(SseHttpErrors.lostConnection(IllegalStateException("bug")))
    }
}
