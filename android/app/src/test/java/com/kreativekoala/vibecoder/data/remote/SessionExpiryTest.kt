package com.kreativekoala.vibecoder.data.remote

import com.kreativekoala.vibecoder.navigation.Screen
import com.kreativekoala.vibecoder.navigation.SessionRoute
import com.kreativekoala.vibecoder.ui.auth.SignInGate
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * 2.8.24 release check: on a dead session the app showed "Please sign in to ..." but never opened sign-in. A 401 from our API now
 * marks the session refused, the navigation opens sign-in on top of the current screen, and only a new sign-in closes it.
 */
class SessionExpiryTest {
    private val api = "vibecoder-api.fly.dev"

    @Before fun setUp() = SessionExpiry.reset()
    @After fun tearDown() = SessionExpiry.reset()

    @Test fun `a 401 from our API marks the session refused`() {
        SessionExpiry.onResponse(401, api, "/api/projects/user/abc")
        assertTrue(SessionExpiry.pending.value)
        SessionExpiry.consume()
        assertFalse(SessionExpiry.pending.value)
    }

    @Test fun `other statuses, other hosts and the GitHub export do not`() {
        SessionExpiry.onResponse(403, api, "/api/projects")
        SessionExpiry.onResponse(500, api, "/api/projects")
        SessionExpiry.onResponse(200, api, "/api/projects")
        SessionExpiry.onResponse(401, "example.com", "/api/projects")
        SessionExpiry.onResponse(401, "127.0.0.1", "/api/projects")
        // GitHub refused the person's GitHub token, not our session
        SessionExpiry.onResponse(401, api, "/api/github/export")
        assertFalse(SessionExpiry.pending.value)
    }

    @Test fun `refusals from requests sent before the new sign-in are ignored for a short while`() {
        SessionExpiry.signedIn(nowMs = 1_000_000)
        SessionExpiry.onResponse(401, api, "/api/projects", nowMs = 1_000_000 + 2_000)
        assertFalse(SessionExpiry.pending.value)
        SessionExpiry.onResponse(401, api, "/api/projects", nowMs = 1_000_000 + SessionExpiry.GRACE_AFTER_SIGN_IN_MS + 1)
        assertTrue(SessionExpiry.pending.value)
    }

    @Test fun `the app's HTTP client reports a 401 from our API`() {
        val refuse = okhttp3.Interceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(401).message("Unauthorized")
                .body("{\"error\":\"Sign in again.\",\"code\":\"auth_required\"}".toResponseBody()).build()
        }
        val client = OkHttpClient.Builder()
            .addInterceptor(AuthInterceptor(object : AccessTokenProvider { override fun tokenFor(host: String): String? = "expired" }))
            .addInterceptor(refuse)
            .build()
        client.newCall(Request.Builder().url("https://$api/api/projects/user/abc").build()).execute().close()
        assertTrue(SessionExpiry.pending.value)
    }

    @Test fun `sign-in opens from an app screen, and is dropped on sign-in or first-run screens`() {
        assertEquals(SessionRoute.Action.NONE, SessionRoute.action(false, Screen.Main.route))
        assertEquals(SessionRoute.Action.NONE, SessionRoute.action(true, null))
        assertEquals(SessionRoute.Action.SIGN_IN, SessionRoute.action(true, Screen.Main.route))
        assertEquals(SessionRoute.Action.SIGN_IN, SessionRoute.action(true, Screen.ProjectDetail.route))
        assertEquals(SessionRoute.Action.DROP, SessionRoute.action(true, Screen.SignIn.route))
        assertEquals(SessionRoute.Action.DROP, SessionRoute.action(true, Screen.Landing.route))
        assertEquals(SessionRoute.Action.DROP, SessionRoute.action(true, Screen.Onboarding.route))
    }

    @Test fun `signing in again needs a new sign-in, not the refused session still on the phone`() {
        assertFalse(SignInGate.done(isAuthenticated = true, signInsCompleted = 0, reauthenticate = true))
        assertTrue(SignInGate.done(isAuthenticated = true, signInsCompleted = 1, reauthenticate = true))
        assertFalse(SignInGate.done(isAuthenticated = false, signInsCompleted = 1, reauthenticate = true))
        // the ordinary sign-in is unchanged: a saved or new session finishes it
        assertTrue(SignInGate.done(isAuthenticated = true, signInsCompleted = 0, reauthenticate = false))
        assertFalse(SignInGate.done(isAuthenticated = false, signInsCompleted = 0, reauthenticate = false))
    }
}
