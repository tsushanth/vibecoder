package com.kreativekoala.vibecoder.data.remote

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import okhttp3.Interceptor
import okhttp3.Response
import okhttp3.logging.HttpLoggingInterceptor
import java.net.UnknownHostException

/**
 * HTTP settings shared by the app's OkHttp clients (AppModule's and SseStreamReader's).
 *
 * Logging: a release build logs nothing. Request headers carry the install hash and URLs carry user and project ids, and logcat is
 * readable by anyone with a cable (2.8.24 release check). Debug builds keep the header log, with the Authorization and install-hash
 * values redacted.
 *
 * Connect timeout: 10 s. It was 30 s, so a phone with a network but no internet waited about 30 s (longer when both the IPv4 and the
 * IPv6 address were tried) before the offline message. Connecting to Fly's proxy takes well under a second even when the app's
 * machine is stopped (the proxy answers the connection and the start-up wait is spent in the read), so 10 s only cuts the dead wait.
 * Read and write timeouts are unchanged: the Retrofit client reads for up to 180 s (publish, plan and other slow calls) and the
 * streaming client for 10 minutes (builds and changes).
 */
object NetworkConfig {
    const val CONNECT_TIMEOUT_S = 10L

    fun loggingLevel(debug: Boolean): HttpLoggingInterceptor.Level =
        if (debug) HttpLoggingInterceptor.Level.HEADERS else HttpLoggingInterceptor.Level.NONE

    fun loggingInterceptor(debug: Boolean): HttpLoggingInterceptor = HttpLoggingInterceptor().apply {
        level = loggingLevel(debug)
        redactHeader("Authorization")
        redactHeader("x-install-hash")
    }
}

/**
 * Fails a request at once when the phone has no network at all (airplane mode, Wi-Fi and mobile data off), instead of waiting for a
 * connection attempt. It throws [UnknownHostException], the same error a failed lookup gives, so every caller shows its usual
 * "check your internet" message and the streaming reader does not treat it as a connection lost mid-request.
 * Only a definite "no network" short-circuits: an unknown state, or a network that has not been validated yet (captive portals,
 * some VPNs), still tries the request.
 */
class OfflineInterceptor(private val isDefinitelyOffline: () -> Boolean) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        if (isDefinitelyOffline()) throw UnknownHostException(OFFLINE_MESSAGE)
        return chain.proceed(chain.request())
    }

    companion object {
        const val OFFLINE_MESSAGE = "offline: no active network" // i18n-ok: exception text, never shown (FailureText)

        /** [context] should be the application context (callers inject it with @ApplicationContext). */
        fun forContext(context: Context): OfflineInterceptor = OfflineInterceptor { NetworkState.isDefinitelyOffline(context) }
    }
}

object NetworkState {
    /** True only when the system reports no active network, or an active one without internet capability. Any error reads as online. */
    fun isDefinitelyOffline(context: Context): Boolean = try {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        if (cm == null) {
            false
        } else {
            val network = cm.activeNetwork
            if (network == null) {
                true
            } else {
                val caps = cm.getNetworkCapabilities(network)
                caps != null && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            }
        }
    } catch (_: Exception) {
        false
    }
}
