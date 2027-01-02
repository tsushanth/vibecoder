package com.kreativekoala.vibecoder.data.remote

import android.content.Context
import com.kreativekoala.vibecoder.data.model.AnswerRequest
import com.kreativekoala.vibecoder.data.model.GenerateRequest
import com.kreativekoala.vibecoder.data.model.ProjectProgress
import com.kreativekoala.vibecoder.data.model.SseEvent
import com.kreativekoala.vibecoder.data.model.TweakRequest
import com.kreativekoala.vibecoder.di.AppModule
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

/** Answers in words and the builder's notes, as the server sends them, and replies from a server that has neither. */
class CollaboratorRepliesTest {
    private val context = mockk<Context>(relaxed = true) { every { getString(any<Int>()) } returns "unknown error"; every { getSystemService(any<String>()) } returns null }
    private val server = MockWebServer()
    private val gson = AppModule.provideGson()

    @Before fun setUp() = server.start()
    @After fun tearDown() = server.shutdown()

    private fun stream(vararg data: String): List<SseEvent> = runBlocking {
        server.enqueue(MockResponse().setBody(data.joinToString("") { "data: $it\n\n" }))
        SseStreamReader(context).stream(server.url("/t").toString(), "{}", requireResult = true).toList()
    }

    @Test fun a_change_request_answered_in_words_ends_the_stream() {
        val events = stream("""{"type":"reply","success":true,"reply":"Press Publish.","used":1,"limit":10}""")
        assertEquals(listOf<SseEvent>(SseEvent.Reply("Press Publish.")), events) // not followed by a "connection lost"
    }

    @Test fun an_empty_answer_is_an_error_not_a_lost_connection() {
        val only = stream("""{"type":"reply","success":true,"reply":"  "}""").single() as SseEvent.Error
        assertFalse(only.connectionLost)
    }

    @Test fun a_busy_server_is_told_apart_from_other_errors() {
        val busy = stream("""{"type":"error","error":"Builders are busy","systemBusy":true,"projectId":"p1"}""").single() as SseEvent.Error
        assertTrue(busy.systemBusy)
        val untyped = stream("""{"error":"Builders are busy","systemBusy":true}""").single() as SseEvent.Error
        assertTrue(untyped.systemBusy)
        assertFalse((stream("""{"type":"error","error":"no","systemBusy":false}""").single() as SseEvent.Error).systemBusy)
        assertFalse((stream("""{"type":"error","error":"no"}""").single() as SseEvent.Error).systemBusy)
    }

    @Test fun a_result_carries_the_notes() {
        val result = stream("""{"type":"result","success":true,"bundle":"B","notes":{"changed":"Blue button.","unchecked":"Not tried.","next":"Add sound."}}""").single() as SseEvent.Result
        assertEquals("Blue button.", result.notes!!.changed)
        assertEquals("Not tried.", result.notes!!.unchecked)
        assertEquals("Add sound.", result.notes!!.next)
        assertFalse(result.notes!!.unchanged)
    }

    @Test fun a_result_from_an_older_server_has_no_notes() {
        val result = stream("""{"type":"result","success":true,"bundle":"B","commitSha":"abc"}""").single() as SseEvent.Result
        assertEquals("B", result.bundle)
        assertNull(result.notes)
    }

    @Test fun progress_with_an_answer_with_notes_and_from_an_older_server() {
        val answered = gson.fromJson("""{"success":true,"status":"reply","phase":"reply","detail":"","percent":0,"events":[],"reply":"Hello."}""", ProjectProgress::class.java)
        assertEquals("reply", answered.status)
        assertEquals("Hello.", answered.reply)
        val ready = gson.fromJson("""{"status":"ready","notes":{"unchanged":true,"unchecked":"Not tried."}}""", ProjectProgress::class.java)
        assertTrue(ready.notes!!.unchanged)
        assertNull(ready.notes!!.changed)
        assertTrue(ready.notes!!.hasContent)
        val old = gson.fromJson("""{"success":true,"status":"ready","percent":100}""", ProjectProgress::class.java)
        assertNull(old.notes)
        assertNull(old.reply)
        assertFalse(gson.fromJson("""{"status":"ready","notes":{}}""", ProjectProgress::class.java).notes!!.hasContent)
    }

    @Test fun each_request_says_what_this_app_can_show() {
        fun sent(body: Any) = gson.toJson(body).substringAfter("\"capabilities\":").substringBefore("]") + "]"
        assertEquals("""["ask","notes","answer","nextSteps","openQuestions","selfTest"]""", sent(GenerateRequest(prompt = "p", userId = "u")))
        assertEquals("""["ask","notes","nextSteps","selfTest"]""", sent(AnswerRequest("u", option = 0, round = 1)))
        assertEquals("""["notes","answer","nextSteps"]""", sent(TweakRequest("u", "make it blue")))
    }
}
