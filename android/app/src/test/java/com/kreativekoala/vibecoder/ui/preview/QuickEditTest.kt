package com.kreativekoala.vibecoder.ui.preview

import com.kreativekoala.vibecoder.data.model.ModesResponse
import com.kreativekoala.vibecoder.data.model.QuickEditResponse
import com.kreativekoala.vibecoder.data.model.QuickEditSet
import com.kreativekoala.vibecoder.data.remote.AccessTokenProvider
import com.kreativekoala.vibecoder.data.remote.AuthInterceptor
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.data.repository.BuildModes
import com.kreativekoala.vibecoder.data.repository.Modes
import com.kreativekoala.vibecoder.di.AppModule
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.io.IOException

class QuickEditTest {
    private lateinit var server: MockWebServer
    private lateinit var api: VibeBuildApi
    private val gson = AppModule.provideGson()

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
        val client = AppModule.buildOkHttpClient(AuthInterceptor(object : AccessTokenProvider { override fun tokenFor(host: String): String? = "tok" }), com.kreativekoala.vibecoder.data.remote.OfflineInterceptor { false }, debug = true)
        api = AppModule.provideRetrofit(client, gson).newBuilder().baseUrl(server.url("/")).build().create(VibeBuildApi::class.java)
    }

    @After fun tearDown() { server.shutdown() }

    private fun json(body: String, code: Int = 200) =
        MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private val el = PickedElement("h1", "Hello", "main > h1", "<h1>Hello</h1>", "rgb(17, 17, 17)", "rgba(0, 0, 0, 0)", "32px")

    // ---- modes ----

    @Test fun modes_quick_edit_only_on_an_explicit_true() {
        assertFalse(Modes.parse(null).quickEdit)
        assertFalse(Modes.parse(ModesResponse(slides = true, sourceDoc = true)).quickEdit)
        assertTrue(Modes.parse(ModesResponse(quickEdit = true)).quickEdit)
        assertEquals(Modes(quickEdit = true), Modes.parse(ModesResponse(quickEdit = true)))
    }

    @Test fun modes_from_the_server_with_and_without_quick_edit() = runBlocking {
        server.enqueue(json("""{"slides":true,"sourceDoc":false}"""))
        assertEquals(Modes(slides = true), BuildModes.fetch(api::getModes)) // today's server: no quickEdit = off
        server.enqueue(json("""{"slides":false,"sourceDoc":false,"quickEdit":true}"""))
        assertEquals(Modes(quickEdit = true), BuildModes.fetch(api::getModes))
        server.enqueue(json("""{"quickEdit":"yes"}"""))
        assertEquals(Modes.OFF, BuildModes.fetch(api::getModes))
        server.enqueue(json("""{"error":"Not found"}""", 404))
        assertEquals(Modes.OFF, BuildModes.fetch(api::getModes))
    }

    // ---- request body ----

    @Test fun request_body_has_only_the_fields_set() = runBlocking {
        server.enqueue(json("""{"success":true,"unchanged":true}"""))
        QuickEdit.send { api.quickEdit("p1", QuickEdit.request("h1", "Hello", QuickEditSet(color = "#7C3AED"))) }
        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/projects/p1/quick-edit", req.path)
        assertEquals("Bearer tok", req.getHeader("Authorization"))
        val body = JSONObject(req.body.readUtf8())
        assertEquals("h1", body.getJSONObject("element").getString("tag"))
        assertEquals("Hello", body.getJSONObject("element").getString("text"))
        val set = body.getJSONObject("set")
        assertEquals("#7c3aed", set.getString("color"))
        assertEquals(listOf("color"), set.keys().asSequence().toList())
    }

    @Test fun request_values_are_cleaned() {
        val r = QuickEdit.request("p", "x".repeat(400), QuickEditSet(text = "  new \n words ", color = "red", background = "#FFFFFF", fontSize = 200))
        assertEquals(300, r.element.text.length)
        assertEquals("new words", r.set.text)
        assertNull(r.set.color)
        assertEquals("#ffffff", r.set.background)
        assertEquals(96, r.set.fontSize)
        assertEquals(8, QuickEdit.clean(QuickEditSet(fontSize = 2)).fontSize)
        assertNull(QuickEdit.clean(QuickEditSet(text = "   ")).text)
        assertEquals("""{"element":{"tag":"h1","text":"Hi"},"set":{"fontSize":18}}""", gson.toJson(QuickEdit.request("h1", "Hi", QuickEditSet(fontSize = 18))))
    }

    // ---- responses ----

    @Test fun saved_and_unchanged() = runBlocking {
        server.enqueue(json("""{"success":true,"commitSha":"abc","bundle":"UEsD","previewUrl":"https://x.vibebuild.app"}"""))
        assertEquals(QuickEditResult.Saved(false, "UEsD", "https://x.vibebuild.app", "abc"),
            QuickEdit.send { api.quickEdit("p", QuickEdit.request("h1", "Hello", QuickEditSet(text = "Hi"))) })
        server.enqueue(json("""{"success":true,"unchanged":true}"""))
        val r = QuickEdit.send { api.quickEdit("p", QuickEdit.request("h1", "Hello", QuickEditSet(text = "Hello"))) }
        assertTrue(r is QuickEditResult.Saved && r.unchanged && r.bundle == null)
    }

    @Test fun errors_are_mapped() = runBlocking {
        val req = QuickEdit.request("h1", "Hello", QuickEditSet(fontSize = 18))
        server.enqueue(json("""{"error":"x","code":"not_editable"}""", 409))
        assertEquals(QuickEditResult.NotEditable, QuickEdit.send { api.quickEdit("p", req) })
        server.enqueue(json("""{"error":"x","code":"save_failed"}""", 502))
        assertEquals(QuickEditResult.Failed("save_failed"), QuickEdit.send { api.quickEdit("p", req) })
        server.enqueue(json("""{"error":"x","code":"busy"}""", 503))
        assertEquals(QuickEditResult.Failed("busy"), QuickEdit.send { api.quickEdit("p", req) })
        server.enqueue(json("""{"error":"Not found"}""", 404)) // the route is off in production
        assertEquals(QuickEditResult.Failed(null), QuickEdit.send { api.quickEdit("p", req) })
        server.enqueue(json("not json", 409))
        assertEquals(QuickEditResult.NotEditable, QuickEdit.send { api.quickEdit("p", req) })
        assertEquals(QuickEditResult.Failed(null), QuickEdit.send { throw IOException("offline") })
        assertEquals(QuickEditResult.Failed(null), QuickEdit.map(QuickEditResponse(success = false)))
        assertEquals(QuickEditResult.NotEditable, QuickEdit.map(QuickEditResponse(code = "not_editable")))
    }

    // ---- size ----

    @Test fun size_is_parsed_from_the_picker() {
        assertEquals(16, QuickEdit.parseSize("16px"))
        assertEquals(16, QuickEdit.parseSize("15.5px"))
        assertEquals(8, QuickEdit.parseSize("4px"))
        assertEquals(96, QuickEdit.parseSize("120px"))
        assertNull(QuickEdit.parseSize(""))
        assertNull(QuickEdit.parseSize(null))
        assertNull(QuickEdit.parseSize("1.2em"))
        assertNull(QuickEdit.parseSize("0px"))
    }

    @Test fun size_steps_by_two_within_8_to_96() {
        assertEquals(18, QuickEdit.step(16, larger = true))
        assertEquals(14, QuickEdit.step(16, larger = false))
        assertEquals(8, QuickEdit.step(9, larger = false))
        assertEquals(8, QuickEdit.step(8, larger = false))
        assertEquals(96, QuickEdit.step(95, larger = true))
        assertEquals(96, QuickEdit.step(96, larger = true))
    }

    @Test fun picker_logs_size_and_parse_reads_it() {
        assertTrue(VisualEdit.SCRIPT.contains("size:String(cs.fontSize||'').slice(0,20)"))
        val p = VisualEdit.parse(VisualEdit.PREFIX + """{"tag":"p","text":"t","path":"p","html":"<p>t</p>","color":"rgb(0, 0, 0)","bg":"","size":"18px"}""")
        assertEquals("18px", p?.size)
        val old = VisualEdit.parse(VisualEdit.PREFIX + """{"tag":"p","text":"t","path":"p","html":"<p>t</p>","color":"","bg":""}""")
        assertEquals("", old?.size)
        assertNull(QuickEditPanelState.from(old!!).size)
    }

    // ---- colours, undo, fallback words ----

    @Test fun css_colours_to_hex() {
        assertEquals("#111111", QuickEdit.cssToHex("rgb(17, 17, 17)"))
        assertEquals("#7c3aed", QuickEdit.cssToHex("rgba(124, 58, 237, 1)"))
        assertEquals("#abcdef", QuickEdit.cssToHex("#ABCDEF"))
        assertNull(QuickEdit.cssToHex("rgba(0, 0, 0, 0)"))
        assertNull(QuickEdit.cssToHex("transparent"))
        assertNull(QuickEdit.cssToHex("rgb(300, 0, 0)"))
    }

    @Test fun undo_puts_back_the_remembered_value() {
        val s = QuickEditPanelState.from(el)
        assertEquals(QuickEditPanelState("Hello", "#111111", null, 32), s)
        assertEquals(QuickEditSet(fontSize = 32), s.inverse(QuickEditSet(fontSize = 34)))
        assertEquals(QuickEditSet(color = "#111111"), s.inverse(QuickEditSet(color = "#dc2626")))
        assertNull(s.inverse(QuickEditSet(background = "#ffffff"))) // see-through before: nothing to write back
        val after = s.after(QuickEditSet(text = "Hi"))
        assertEquals("Hi", after.text)
        assertEquals(QuickEditSet(text = "Hello"), s.inverse(QuickEditSet(text = "Hi")))
        // the undo request finds the element by its new text
        assertEquals("Hi", QuickEdit.request(el.tag, after.text, s.inverse(QuickEditSet(text = "Hi"))!!).element.text)
    }

    @Test fun send_as_a_change_uses_the_visual_edit_words() {
        assertEquals(VisualEdit.textChange(el, "Hi"), QuickEdit.fallbackWords(el, "Hello", QuickEditSet(text = "Hi")))
        assertEquals(VisualEdit.colourChange(el, false, "#dc2626"), QuickEdit.fallbackWords(el, "Hello", QuickEditSet(color = "#dc2626")))
        assertEquals(VisualEdit.colourChange(el, true, "#ffffff"), QuickEdit.fallbackWords(el, "Hello", QuickEditSet(background = "#ffffff")))
        assertEquals(VisualEdit.scopedChange("Make the text size of this element 18px.", el), QuickEdit.fallbackWords(el, "Hello", QuickEditSet(fontSize = 18)))
    }
}
