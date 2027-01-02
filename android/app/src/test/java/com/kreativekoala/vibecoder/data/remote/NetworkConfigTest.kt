package com.kreativekoala.vibecoder.data.remote

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.kreativekoala.vibecoder.di.AppModule
import io.mockk.every
import io.mockk.mockk
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.logging.HttpLoggingInterceptor
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.net.UnknownHostException

/**
 * 2.8.24 (124) release check: the release build logged every request's headers (install hash, URLs with user ids) to logcat, and
 * offline errors took about 30 s to show (30 s connect timeout).
 */
class NetworkConfigTest {
    private lateinit var server: MockWebServer
    private val passThrough = Interceptor { it.proceed(it.request()) }

    @Before fun setUp() { server = MockWebServer().also { it.start() } }
    @After fun tearDown() = server.shutdown()

    private fun loggingOf(debug: Boolean): HttpLoggingInterceptor =
        AppModule.buildOkHttpClient(passThrough, OfflineInterceptor { false }, debug).interceptors.filterIsInstance<HttpLoggingInterceptor>().single()

    @Test fun `release build logs no requests`() {
        assertEquals(HttpLoggingInterceptor.Level.NONE, NetworkConfig.loggingLevel(debug = false))
        assertEquals(HttpLoggingInterceptor.Level.NONE, loggingOf(debug = false).level)
    }

    @Test fun `debug build keeps the header log`() {
        assertEquals(HttpLoggingInterceptor.Level.HEADERS, NetworkConfig.loggingLevel(debug = true))
        assertEquals(HttpLoggingInterceptor.Level.HEADERS, loggingOf(debug = true).level)
    }

    @Test fun `release build writes nothing to the log for a request`() {
        val lines = mutableListOf<String>()
        val logging = HttpLoggingInterceptor { lines += it }.apply { level = NetworkConfig.loggingLevel(debug = false) }
        server.enqueue(MockResponse().setBody("{}"))
        val client = okhttp3.OkHttpClient.Builder()
            .addInterceptor { it.proceed(it.request().newBuilder().header("x-install-hash", "secret-hash").build()) }
            .addInterceptor(logging).build()
        client.newCall(Request.Builder().url(server.url("/api/projects/user-123")).build()).execute().close()
        assertTrue(lines.toString(), lines.isEmpty())
    }

    @Test fun `connect timeout is 10 s, read and write timeouts unchanged`() {
        val client = AppModule.buildOkHttpClient(passThrough, OfflineInterceptor { false }, debug = false)
        assertEquals(10_000, client.connectTimeoutMillis)
        assertEquals(180_000, client.readTimeoutMillis)
        assertEquals(60_000, client.writeTimeoutMillis)
    }

    @Test fun `no network fails at once with the lookup error and never sends the request`() {
        val client = AppModule.buildOkHttpClient(passThrough, OfflineInterceptor { true }, debug = false)
        val started = System.nanoTime()
        try {
            client.newCall(Request.Builder().url(server.url("/api/projects")).build()).execute()
            fail("expected UnknownHostException")
        } catch (e: UnknownHostException) {
            // FailureText maps IOException to the connection message; SseHttpErrors does not count it as a lost connection
            assertFalse(SseHttpErrors.lostConnection(e))
        }
        assertTrue((System.nanoTime() - started) / 1_000_000 < 2_000)
        assertEquals(0, server.requestCount)
    }

    @Test fun `with a network the request goes through`() {
        server.enqueue(MockResponse().setBody("{}"))
        val client = AppModule.buildOkHttpClient(passThrough, OfflineInterceptor { false }, debug = false)
        client.newCall(Request.Builder().url(server.url("/api/projects")).build()).execute().use { assertEquals(200, it.code) }
        assertEquals(1, server.requestCount)
    }

    private fun contextWith(cm: ConnectivityManager?): Context = mockk(relaxed = true) {
        every { getSystemService(Context.CONNECTIVITY_SERVICE) } returns cm
    }

    @Test fun `offline only when the system reports no network or one without internet`() {
        val network = mockk<Network>()
        val noNetwork = mockk<ConnectivityManager> { every { activeNetwork } returns null }
        assertTrue(NetworkState.isDefinitelyOffline(contextWith(noNetwork)))

        val withInternet = mockk<NetworkCapabilities> { every { hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) } returns true }
        val online = mockk<ConnectivityManager> { every { activeNetwork } returns network; every { getNetworkCapabilities(network) } returns withInternet }
        assertFalse(NetworkState.isDefinitelyOffline(contextWith(online)))

        val noInternet = mockk<NetworkCapabilities> { every { hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) } returns false }
        val localOnly = mockk<ConnectivityManager> { every { activeNetwork } returns network; every { getNetworkCapabilities(network) } returns noInternet }
        assertTrue(NetworkState.isDefinitelyOffline(contextWith(localOnly)))

        // unknown capabilities, no service, or an error (for example a missing permission): let the request try
        val unknown = mockk<ConnectivityManager> { every { activeNetwork } returns network; every { getNetworkCapabilities(network) } returns null }
        assertFalse(NetworkState.isDefinitelyOffline(contextWith(unknown)))
        assertFalse(NetworkState.isDefinitelyOffline(contextWith(null)))
        val denied = mockk<ConnectivityManager> { every { activeNetwork } throws SecurityException("no ACCESS_NETWORK_STATE") }
        assertFalse(NetworkState.isDefinitelyOffline(contextWith(denied)))
    }
}
