package com.kreativekoala.vibecoder.util

import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.util.ServerErrorText.Kind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerErrorTextTest {
    private fun http(status: Int, body: String) = ServerErrorText.classifyHttp(status, body)

    @Test fun theApisCodeDecidesTheText() {
        assertEquals(Kind.FAIR_USE_DAILY, http(429, """{"error":"x","code":"fair_use_limit","scope":"daily_generations"}""").kind)
        assertEquals(Kind.FAIR_USE_TWEAKS, http(429, """{"error":"x","code":"fair_use_limit","scope":"tweaks_per_project","limit":20}""").kind)
        assertEquals(20, http(429, """{"error":"x","code":"fair_use_limit","scope":"tweaks_per_project","limit":20}""").number)
        assertEquals(Kind.RATE_LIMITED, http(429, """{"error":"Rate limit exceeded. Try again in an hour.","code":"rate_limited"}""").kind)
        assertEquals(Kind.PROMPT_LOOKS_LIKE_CODE, http(400, """{"error":"x","code":"prompt_looks_like_code"}""").kind)
        assertEquals(Kind.PROMPT_HAS_URL, http(400, """{"error":"x","code":"prompt_has_url"}""").kind)
        assertEquals(Kind.BUILD_TIMEOUT, http(504, """{"error":"x","code":"build_timeout"}""").kind)
        assertEquals(Kind.BUILD_FAILED, http(500, """{"error":"x","code":"build_failed"}""").kind)
        assertEquals(Kind.PLAN_UNAVAILABLE, http(503, """{"error":"x","code":"plan_unavailable"}""").kind)
        assertEquals(Kind.AUTH_REQUIRED, http(401, """{"error":"x","code":"auth_required"}""").kind)
    }

    @Test fun theCodeWinsOverTheMessageAndTheStatus() {
        assertEquals(Kind.BUILD_FAILED, http(429, """{"error":"Rate limit exceeded","code":"build_failed"}""").kind)
    }

    @Test fun serversWithoutCodesAreRecognisedByTheirKnownEnglishText() {
        assertEquals(Kind.FAIR_USE_DAILY, http(429, """{"error":"You have reached today's fair-use limit, try again tomorrow."}""").kind)
        assertEquals(Kind.FAIR_USE_TWEAKS, http(429, """{"error":"You have reached the fair-use limit of 20 tweaks on this project. Start a new project to keep building."}""").kind)
        assertEquals(20, http(429, """{"error":"You have reached the fair-use limit of 20 tweaks on this project."}""").number)
        assertEquals(Kind.RATE_LIMITED, http(429, """{"error":"Rate limit exceeded. Try again in an hour."}""").kind)
        assertEquals(Kind.PROMPT_TOO_LONG, http(400, """{"error":"Description must be under 2000 characters"}""").kind)
        assertEquals(2000, http(400, """{"error":"Description must be under 2000 characters"}""").number)
        assertEquals(1000, http(400, """{"error":"prompt must be under 1000 characters"}""").number)
        assertEquals(Kind.PROMPT_LOOKS_LIKE_CODE, http(400, """{"error":"Please describe your app idea in plain language instead of pasting code."}""").kind)
        assertEquals(Kind.PROMPT_HAS_URL, http(400, """{"error":"Please describe your app idea in your own words instead of pasting URLs."}""").kind)
        assertEquals(Kind.BUILD_TIMEOUT, http(504, """{"error":"Project generation timed out. Try a simpler idea."}""").kind)
        assertEquals(Kind.BUILD_FAILED, http(500, """{"error":"Could not start your build. Please try again."}""").kind)
        assertEquals(Kind.BUILD_FAILED, ServerErrorText.classify(null, null, "Build failed. Please retry.").kind)
        assertEquals(Kind.PLAN_UNAVAILABLE, http(503, """{"error":"Planning is temporarily unavailable. You can still build directly."}""").kind)
    }

    @Test fun unknownTextFallsBackToTheStatusAndThenToAGenericMessageNeverTheServersWords() {
        assertEquals(Kind.RATE_LIMITED, http(429, """{"error":"something new"}""").kind)
        assertEquals(Kind.RATE_LIMITED, http(429, "").kind)
        assertEquals(Kind.BUILD_TIMEOUT, http(504, "<html>Gateway Timeout</html>").kind)
        assertEquals(Kind.AUTH_REQUIRED, http(401, "{}").kind)
        for (body in listOf("", "<html>oops</html>", "{}", """{"error":{"code":1}}""", """{"error":"boom"}""", "not json")) assertEquals(Kind.SERVER, http(500, body).kind)
        assertEquals(Kind.SERVER, http(400, """{"error":"userId is required"}""").kind)
        assertEquals(Kind.SERVER, ServerErrorText.classify(null, "a_code_we_do_not_know", "Some English text").kind)
    }

    // review of PR 172: an unknown message keeps its text (the old behaviour) instead of "something went wrong on our side"
    @Test fun anUnknownMessageKeepsTheServersText() {
        val scan = "We could not finish this app safely: the code that was generated tried to include a secret key or contact an outside service. Please try again, and describe the idea so it works on its own without keys or outside services."
        assertEquals(scan, ServerErrorText.classify(null, null, scan).raw)
        assertEquals(scan, http(500, "{\"error\":\"$scan\"}").raw)
        // the real API stamps code "server_error" on every 5xx JSON body: the text must survive that code
        assertEquals(scan, http(500, "{\"error\":\"$scan\",\"code\":\"server_error\"}").raw)
        assertEquals(scan, ServerErrorText.classify(null, "server_error", scan).raw)
        assertEquals("userId is required", http(400, """{"error":"userId is required"}""").raw)
        assertEquals("Some English text", ServerErrorText.classify(null, "a_code_we_do_not_know", "Some English text").raw)
        assertEquals(300, ServerErrorText.classify(null, null, "x".repeat(900)).raw?.length)
    }

    @Test fun aSpecificMessageWinsOverTheGenericServerErrorCode() {
        assertEquals(Kind.PLAN_UNAVAILABLE, http(503, """{"error":"Planning is temporarily unavailable. You can still build directly.","code":"server_error"}""").kind)
        assertEquals(Kind.BUILD_TIMEOUT, http(500, """{"error":"Project generation timed out. Try a simpler idea.","code":"server_error"}""").kind)
        assertEquals(Kind.SERVER, http(500, """{"code":"server_error"}""").kind)
        // a specific code still wins over the message
        assertEquals(Kind.RATE_LIMITED, http(429, """{"error":"Project generation timed out","code":"rate_limited"}""").kind)
    }

    @Test fun recognisedErrorsAndEmptyBodiesHaveNoRawText() {
        assertNull(http(429, """{"error":"Rate limit exceeded. Try again in an hour."}""").raw)
        assertNull(http(500, """{"code":"server_error"}""").raw)
        for (body in listOf("", "<html>oops</html>", "{}", "not json")) assertNull(http(500, body).raw)
    }

    @Test fun onlyConnectivityFailuresAreOffline() {
        assertEquals(Kind.OFFLINE, ServerErrorText.kindForException(java.net.UnknownHostException("host")))
        assertEquals(Kind.OFFLINE, ServerErrorText.kindForException(java.net.ConnectException("refused")))
        assertEquals(Kind.OFFLINE, ServerErrorText.kindForException(javax.net.ssl.SSLHandshakeException("tls")))
        assertEquals(Kind.BUILD_TIMEOUT, ServerErrorText.kindForException(java.net.SocketTimeoutException("timeout")))
        assertEquals(Kind.STREAM_ERROR, ServerErrorText.kindForException(java.io.IOException("unexpected end of stream")))
        assertEquals(Kind.STREAM_ERROR, ServerErrorText.kindForException(IllegalStateException("closed")))
    }

    @Test fun everyKindHasItsOwnStringAndTheKnownOnesReuseTheExistingTranslations() {
        val ids = Kind.values().map { ServerErrorText.resFor(it) }
        assertEquals(ids.size, ids.toSet().size)
        assertEquals(R.string.err_rate_limit, ServerErrorText.resFor(Kind.RATE_LIMITED))
        assertEquals(R.string.err_prompt_no_code, ServerErrorText.resFor(Kind.PROMPT_LOOKS_LIKE_CODE))
        assertEquals(R.string.err_prompt_no_urls, ServerErrorText.resFor(Kind.PROMPT_HAS_URL))
        assertEquals(R.string.err_build_failed, ServerErrorText.resFor(Kind.BUILD_FAILED))
        assertNotEquals(R.string.err_server_error, ServerErrorText.resFor(Kind.OFFLINE))
    }

    @Test fun numbersOnlyAccompanyTheKindsThatShowThem() {
        assertNull(ServerErrorText.classify(429, "rate_limited", "Rate limit exceeded. Try again in 60 minutes").number)
        assertEquals(2000, ServerErrorText.classify(400, "prompt_too_long", null).number)
    }
}
