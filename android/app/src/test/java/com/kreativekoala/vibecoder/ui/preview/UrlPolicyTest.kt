package com.kreativekoala.vibecoder.ui.preview

import org.junit.Assert.assertEquals
import org.junit.Test

class UrlPolicyTest {
    private val host = "shop.vibebuild.cc"
    private val assets = "file:///android_asset/"

    private fun decide(url: String?, appHost: String? = host, fileRoot: String? = null, main: Boolean = true) =
        UrlPolicy.decide(url, appHost, fileRoot, main)

    private fun ext(uri: String, fallback: String? = null) = UrlAction.OpenExternal(uri, fallback)

    // ---- the app's own origin stays in the app ----

    @Test fun own_origin_stays() {
        assertEquals(UrlAction.LoadInApp, decide("https://shop.vibebuild.cc/index.html"))
        assertEquals(UrlAction.LoadInApp, decide("https://shop.vibebuild.cc"))
        assertEquals(UrlAction.LoadInApp, decide("HTTPS://SHOP.VibeBuild.CC/a?b=1#c"))
        assertEquals(UrlAction.LoadInApp, decide("https://shop.vibebuild.cc:443/x"))
        assertEquals(UrlAction.LoadInApp, decide("https://shop.vibebuild.cc./x"))
    }

    @Test fun lookalike_hosts_are_external() {
        val bad = "https://shop.vibebuild.cc.evil.example/x"
        assertEquals(ext(bad), decide(bad))
        val userinfo = "https://shop.vibebuild.cc@evil.example/x"
        assertEquals(ext(userinfo), decide(userinfo))
        val query = "https://evil.example/?u=https://shop.vibebuild.cc/"
        assertEquals(ext(query), decide(query))
        val backslash = "https://evil.example\\@shop.vibebuild.cc/"
        assertEquals(ext(backslash), decide(backslash))
        val other = "https://other.vibebuild.cc/x"
        assertEquals(ext(other), decide(other))
    }

    // ---- other web hosts and chat links go to the system ----

    @Test fun whatsapp_web_link_goes_to_system() {
        val u = "https://wa.me/14255550100?text=Hello%20there"
        assertEquals(ext(u), decide(u))
    }

    @Test fun whatsapp_scheme_goes_to_system_with_web_fallback() {
        assertEquals(
            ext("whatsapp://send/?phone=14255550100&text=Hi", "https://api.whatsapp.com/send/?phone=14255550100&text=Hi"),
            decide("whatsapp://send/?phone=14255550100&text=Hi")
        )
        assertEquals(
            ext("whatsapp://send?phone=1", "https://api.whatsapp.com/send?phone=1"),
            decide("WhatsApp://send?phone=1")
        )
        // only the send entry point has a web equivalent
        assertEquals(ext("whatsapp://x"), decide("whatsapp://x"))
    }

    @Test fun phone_mail_sms_upi_geo_go_to_system() {
        for (u in listOf("tel:+14255550100", "mailto:a@b.example?subject=Hi", "sms:+14255550100?body=Hi", "smsto:+14255550100",
            "upi://pay?pa=x@bank&pn=Shop&am=1", "geo:0,0?q=cafe")) {
            assertEquals(u, ext(u), decide(u))
        }
    }

    @Test fun file_mode_sends_every_web_link_to_system() {
        val u = "https://example.com/"
        assertEquals(ext(u), decide(u, appHost = null, fileRoot = assets))
    }

    // ---- subframes ----

    @Test fun subframes_load_web_pages_but_never_launch_apps() {
        assertEquals(UrlAction.LoadInApp, decide("https://www.example.com/embed", main = false))
        assertEquals(UrlAction.Ignore, decide("whatsapp://send?phone=1", main = false))
        assertEquals(UrlAction.Ignore, decide("tel:+14255550100", main = false))
        assertEquals(UrlAction.Ignore, decide("intent://x#Intent;scheme=whatsapp;end", main = false))
    }

    // ---- intent: URIs are parsed, never started ----

    @Test fun intent_uri_is_rebuilt_from_scheme_only() {
        assertEquals(
            ext("whatsapp://send?phone=1", "https://api.whatsapp.com/send?phone=1"),
            decide("intent://send?phone=1#Intent;scheme=whatsapp;package=com.whatsapp;end")
        )
        assertEquals(ext("tel:123"), decide("intent:123#Intent;scheme=tel;end"))
    }

    @Test fun intent_component_selector_action_extras_are_dropped() {
        assertEquals(
            ext("whatsapp://x"),
            decide("intent://x#Intent;scheme=whatsapp;component=com.evil/.Boom;action=android.intent.action.CALL;S.k=v;SEL;end")
        )
        assertEquals(
            ext("tel://x"),
            decide("intent://x#Intent;action=android.intent.action.CALL;scheme=tel;launchFlags=0x10000000;end")
        )
    }

    @Test fun intent_with_disallowed_scheme_is_ignored() {
        for (s in listOf("javascript", "file", "content", "intent", "market", "android-app", "data", "ftp", "")) {
            assertEquals(s, UrlAction.Ignore, decide("intent://x#Intent;scheme=$s;end"))
        }
        assertEquals(UrlAction.Ignore, decide("intent://x#Intent;end"))
        assertEquals(UrlAction.Ignore, decide("intent://x"))
        assertEquals(UrlAction.Ignore, decide("intent:#Intent;component=com.evil/.Boom;end"))
    }

    @Test fun intent_browser_fallback_only_http_and_https() {
        assertEquals(
            ext("https://example.com/get?a=1"),
            decide("intent://x#Intent;scheme=zxing;S.browser_fallback_url=https%3A%2F%2Fexample.com%2Fget%3Fa%3D1;end")
        )
        // an own-origin fallback is loaded as that URL, never as the intent: URL itself (the WebView cannot load intent:)
        assertEquals(
            UrlAction.Navigate("https://shop.vibebuild.cc/help"),
            decide("intent://x#Intent;scheme=zxing;S.browser_fallback_url=https%3A%2F%2Fshop.vibebuild.cc%2Fhelp;end")
        )
        for (f in listOf("javascript%3Aalert(1)", "intent%3A%2F%2Fx%23Intent%3Bscheme%3Dtel%3Bend", "file%3A%2F%2F%2Fdata%2Fx", "tel%3A123", "not%20a%20url")) {
            assertEquals(f, UrlAction.Ignore, decide("intent://x#Intent;scheme=zxing;S.browser_fallback_url=$f;end"))
        }
    }

    @Test fun allowed_intent_scheme_keeps_fallback_as_second_choice() {
        assertEquals(
            ext("whatsapp://send?phone=1", "https://example.com/wa"),
            decide("intent://send?phone=1#Intent;scheme=whatsapp;S.browser_fallback_url=https%3A%2F%2Fexample.com%2Fwa;end")
        )
    }

    @Test fun intent_to_web_scheme_goes_through_the_origin_rule() {
        assertEquals(UrlAction.Navigate("https://shop.vibebuild.cc/a"), decide("intent://shop.vibebuild.cc/a#Intent;scheme=https;end"))
        assertEquals(ext("https://example.com/a"), decide("intent://example.com/a#Intent;scheme=https;end"))
    }

    // ---- everything else ----

    @Test fun unknown_and_dangerous_schemes_are_ignored() {
        for (u in listOf("market://details?id=x", "content://media/1", "ftp://example.com/x", "foo://bar", "android-app://com.x", "sms-evil:1",
            "file:///android_asset/x.html", "file:///data/data/x/databases/y")) {
            assertEquals(u, UrlAction.Ignore, decide(u))
        }
    }

    @Test fun in_page_schemes_stay() {
        for (u in listOf("about:blank", "javascript:void(0)", "data:text/plain,hi", "blob:https://shop.vibebuild.cc/uuid")) {
            assertEquals(u, UrlAction.LoadInApp, decide(u))
        }
    }

    @Test fun file_urls_only_under_the_given_root() {
        assertEquals(UrlAction.LoadInApp, decide("file:///android_asset/index.html", appHost = null, fileRoot = assets))
        assertEquals(UrlAction.LoadInApp, decide("file:///android_asset/a/b.html?x=1#y", appHost = null, fileRoot = assets))
        assertEquals(UrlAction.Ignore, decide("file:///data/data/x/y.html", appHost = null, fileRoot = assets))
        assertEquals(UrlAction.Ignore, decide("file:///android_asset/../../data/x", appHost = null, fileRoot = assets))
        assertEquals(UrlAction.Ignore, decide("file:///android_asset/%2e%2e/x", appHost = null, fileRoot = assets))
        assertEquals(UrlAction.Ignore, decide("file:///android_assetx/index.html", appHost = null, fileRoot = assets))
    }

    @Test fun malformed_input_is_ignored() {
        assertEquals(UrlAction.Ignore, decide(null))
        assertEquals(UrlAction.Ignore, decide(""))
        assertEquals(UrlAction.Ignore, decide("   "))
        assertEquals(UrlAction.Ignore, decide("no-scheme-here"))
        assertEquals(UrlAction.Ignore, decide("1http://x"))
        assertEquals(UrlAction.Ignore, decide("https://example.com/\nX: y"))
        assertEquals(UrlAction.Ignore, decide("tel:123\u0000"))
        assertEquals(UrlAction.Ignore, decide("https://example.com/" + "a".repeat(20000)))
    }

    @Test fun surrounding_whitespace_is_trimmed() {
        assertEquals(ext("tel:123"), decide("  tel:123 "))
    }

    // ---- new windows (window.open, target=_blank) ----

    private fun win(url: String?, appHost: String? = host, fileRoot: String? = null) = UrlPolicy.decideNewWindow(url, appHost, fileRoot)

    @Test fun new_window_loads_only_http_and_app_files() {
        assertEquals(UrlAction.Navigate("https://shop.vibebuild.cc/p2.html"), win("https://shop.vibebuild.cc/p2.html"))
        assertEquals(UrlAction.Navigate("https://shop.vibebuild.cc/p2.html"), win("  https://shop.vibebuild.cc/p2.html "))
        assertEquals(UrlAction.Navigate("file:///android_asset/a.html"), win("file:///android_asset/a.html", appHost = null, fileRoot = assets))
        assertEquals(UrlAction.Ignore, win("file:///data/x.html", appHost = null, fileRoot = assets))
    }

    @Test fun new_window_never_loads_in_page_schemes_into_the_app() {
        for (u in listOf("data:text/html,<h1>Sign in</h1>", "about:blank", "about:blank#x", "blob:https://shop.vibebuild.cc/uuid",
            "javascript:document.body.innerHTML=1", "DATA:text/html,x", "intent://x#Intent;scheme=data;end")) {
            assertEquals(u, UrlAction.Ignore, win(u))
        }
    }

    @Test fun new_window_sends_external_targets_to_the_system() {
        assertEquals(ext("https://wa.me/1"), win("https://wa.me/1"))
        assertEquals(ext("tel:123"), win("tel:123"))
        assertEquals(UrlAction.Navigate("https://shop.vibebuild.cc/a"), win("intent://shop.vibebuild.cc/a#Intent;scheme=https;end"))
        assertEquals(UrlAction.Ignore, win(null))
    }

    @Test fun userinfo_pointing_at_the_own_host_is_not_external() {
        // https://own@evil is external (covered above); the host after the last @ decides, a backslash ends the authority
        assertEquals(UrlAction.LoadInApp, decide("https://user:pw@shop.vibebuild.cc/x"))
        assertEquals(UrlAction.LoadInApp, decide("https://shop.vibebuild.cc\\@evil.example/"))
    }
}
