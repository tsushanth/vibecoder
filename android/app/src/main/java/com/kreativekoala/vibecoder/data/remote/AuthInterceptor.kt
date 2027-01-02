package com.kreativekoala.vibecoder.data.remote

import com.kreativekoala.vibecoder.BuildConfig
import okhttp3.Interceptor
import okhttp3.Response
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class AuthInterceptor @Inject constructor(
    private val tokens: AccessTokenProvider
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        val builder = original.newBuilder()
            .addHeader("x-platform", "android")
            .addHeader("x-app-version", BuildConfig.VERSION_NAME)
            // previews run a project's files away from this app's own (WebViewComposable), so the server may send anyone's
            .addHeader("x-preview-isolated", "1")
            .addHeader("Content-Type", "application/json")
        // Random-id hash (SessionTrail) so the server's app_open row can join this install's "Enjoying?" answers to its own events.
        com.kreativekoala.enjoy.SessionTrail.installHash()?.let { builder.header("x-install-hash", it) }
        // A caller that set its own Authorization keeps it. A lookup failure behaves like being signed out.
        if (original.header("Authorization") == null) {
            val token = try { tokens.tokenFor(original.url.host) } catch (e: Exception) { null }
            if (token != null) builder.header("Authorization", "Bearer $token")
        }
        val response = chain.proceed(builder.build())
        // a 401 from our API: the session is dead, the app takes the person to sign-in (SessionExpiry)
        SessionExpiry.onResponse(response.code, original.url.host, original.url.encodedPath)
        return response
    }
}
