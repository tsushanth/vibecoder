package com.kreativekoala.vibecoder.ui.preview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkCoreTest {
    private class FakeHost(private val handlers: Set<String> = emptySet(), private val throwOn: Map<String, RuntimeException> = emptyMap()) : LinkHost {
        val started = ArrayList<String>()
        val loaded = ArrayList<String>()
        var noApp = 0
        override fun startView(uri: String): Boolean {
            throwOn[uri]?.let { throw it }
            started.add(uri)
            return uri in handlers
        }
        override fun loadInApp(url: String) { loaded.add(url) }
        override fun showNoApp() { noApp++ }
    }

    private var now = 0L
    private val limiter = LaunchLimiter({ now }, refillMs = 3000, burst = 2)
    private fun core(host: FakeHost, appHost: String? = "shop.vibebuild.cc", fileRoot: String? = null) = LinkCore(appHost, fileRoot, limiter, host)

    // ---- navigation ----

    @Test fun own_pages_are_left_to_the_webview() {
        val h = FakeHost()
        assertFalse(core(h).onNavigation("https://shop.vibebuild.cc/a", true, false))
        assertTrue(h.started.isEmpty() && h.loaded.isEmpty())
    }

    @Test fun external_link_is_started_and_the_webview_does_not_load_it() {
        val h = FakeHost(handlers = setOf("https://wa.me/1"))
        assertTrue(core(h).onNavigation("https://wa.me/1", true, true))
        assertEquals(listOf("https://wa.me/1"), h.started)
        assertEquals(0, h.noApp)
    }

    @Test fun ignored_urls_are_swallowed() {
        val h = FakeHost()
        assertTrue(core(h).onNavigation("market://details?id=x", true, true))
        assertTrue(h.started.isEmpty() && h.loaded.isEmpty() && h.noApp == 0)
    }

    @Test fun own_origin_intent_is_loaded_as_its_target() {
        val h = FakeHost()
        assertTrue(core(h).onNavigation("intent://shop.vibebuild.cc/a#Intent;scheme=https;end", true, false))
        assertEquals(listOf("https://shop.vibebuild.cc/a"), h.loaded)
        assertTrue(h.started.isEmpty())
    }

    // ---- no handler, never a crash ----

    @Test fun nothing_can_handle_it_tries_the_fallback_then_says_so() {
        val h = FakeHost()
        assertTrue(core(h).onNavigation("whatsapp://send?phone=1", true, true))
        assertEquals(listOf("whatsapp://send?phone=1", "https://api.whatsapp.com/send?phone=1"), h.started)
        assertEquals(1, h.noApp)
    }

    @Test fun fallback_is_used_when_the_first_choice_has_no_handler() {
        val h = FakeHost(handlers = setOf("https://api.whatsapp.com/send?phone=1"))
        core(h).onNavigation("whatsapp://send?phone=1", true, true)
        assertEquals(0, h.noApp)
    }

    @Test fun no_handler_and_no_fallback_says_so_once() {
        val h = FakeHost()
        core(h).onNavigation("tel:123", true, true)
        assertEquals(listOf("tel:123"), h.started)
        assertEquals(1, h.noApp)
    }

    @Test fun a_security_exception_from_the_launch_is_a_missing_handler_not_a_crash() {
        val h = FakeHost(throwOn = mapOf("tel:123" to SecurityException("denied")))
        assertTrue(core(h).onNavigation("tel:123", true, true))
        assertEquals(1, h.noApp)
        val h2 = FakeHost(throwOn = mapOf("whatsapp://send?phone=1" to SecurityException("x")), handlers = setOf("https://api.whatsapp.com/send?phone=1"))
        core(h2).onNavigation("whatsapp://send?phone=1", true, true)
        assertEquals(0, h2.noApp)
        assertEquals(listOf("https://api.whatsapp.com/send?phone=1"), h2.started)
    }

    // ---- launches without a user gesture are rate limited ----

    @Test fun gesture_less_launches_are_limited_to_a_burst_then_one_per_interval() {
        val h = FakeHost(handlers = setOf("tel:1", "tel:2", "tel:3", "tel:4", "tel:5"))
        val c = core(h)
        for (n in 1..4) assertTrue(c.onNavigation("tel:$n", true, false)) // swallowed either way
        assertEquals(listOf("tel:1", "tel:2"), h.started)
        now = 2999
        c.onNavigation("tel:3", true, false)
        assertEquals(2, h.started.size)
        now = 3000
        c.onNavigation("tel:3", true, false)
        assertEquals(listOf("tel:1", "tel:2", "tel:3"), h.started)
        c.onNavigation("tel:4", true, false)
        assertEquals(3, h.started.size)
        now = 9000 // two intervals pass: two more, never more than the burst
        c.onNavigation("tel:4", true, false); c.onNavigation("tel:5", true, false); c.onNavigation("tel:5", true, false)
        assertEquals(listOf("tel:1", "tel:2", "tel:3", "tel:4", "tel:5"), h.started)
    }

    @Test fun tap_await_redirect_pattern_still_works_once() {
        val h = FakeHost(handlers = setOf("https://pay.example/checkout/1"))
        assertTrue(core(h).onNavigation("https://pay.example/checkout/1", true, false))
        assertEquals(listOf("https://pay.example/checkout/1"), h.started)
    }

    @Test fun launches_with_a_gesture_are_not_limited() {
        val h = FakeHost(handlers = setOf("tel:1"))
        val c = core(h)
        repeat(10) { c.onNavigation("tel:1", true, true) }
        assertEquals(10, h.started.size)
    }

    @Test fun limiter_never_banks_more_than_the_burst_and_survives_a_clock_going_back() {
        var t = 1000L
        val l = LaunchLimiter({ t }, 3000, 2)
        t = 1_000_000
        assertTrue(l.tryAcquire()); assertTrue(l.tryAcquire()); assertFalse(l.tryAcquire())
        t = 10
        assertFalse(l.tryAcquire())
        t = 1_000_000 + 3000
        assertTrue(l.tryAcquire())
    }

    // ---- new windows ----

    @Test fun popup_without_a_user_gesture_or_transport_is_refused() {
        val c = core(FakeHost())
        assertFalse(c.acceptNewWindow(isUserGesture = false, hasTransport = true))
        assertFalse(c.acceptNewWindow(isUserGesture = true, hasTransport = false))
        assertTrue(c.acceptNewWindow(isUserGesture = true, hasTransport = true))
    }

    @Test fun popup_target_is_routed_once_and_only_http_loads_in_the_app() {
        val h = FakeHost(handlers = setOf("https://wa.me/1"))
        val s = NewWindowSession(core(h))
        assertFalse(s.take(null)); assertFalse(s.take("")); assertFalse(s.take("about:blank"))
        assertTrue(s.take("https://wa.me/1"))
        assertFalse(s.take("https://shop.vibebuild.cc/later"))
        assertEquals(listOf("https://wa.me/1"), h.started)
        assertTrue(h.loaded.isEmpty())
    }

    @Test fun popup_own_page_loads_in_place() {
        val h = FakeHost()
        assertTrue(NewWindowSession(core(h)).take("https://shop.vibebuild.cc/p2.html"))
        assertEquals(listOf("https://shop.vibebuild.cc/p2.html"), h.loaded)
    }

    @Test fun popup_data_blob_about_never_reach_the_main_webview() {
        for (u in listOf("data:text/html,<h1>x</h1>", "blob:https://shop.vibebuild.cc/u", "about:blank#x", "javascript:alert(1)")) {
            val h = FakeHost()
            assertTrue(u, NewWindowSession(core(h)).take(u))
            assertTrue(u, h.loaded.isEmpty() && h.started.isEmpty())
        }
    }
}
