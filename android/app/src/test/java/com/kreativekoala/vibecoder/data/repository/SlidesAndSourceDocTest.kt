package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildPlan
import com.kreativekoala.vibecoder.data.model.GenerateRequest
import com.kreativekoala.vibecoder.data.model.ModesResponse
import com.kreativekoala.vibecoder.data.model.PlanRequest
import com.kreativekoala.vibecoder.data.model.SourceDoc
import com.kreativekoala.vibecoder.data.remote.AccessTokenProvider
import com.kreativekoala.vibecoder.data.remote.AuthInterceptor
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.di.AppModule
import com.kreativekoala.vibecoder.ui.create.SourceDocReader
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException

class SlidesAndSourceDocTest {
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

    // ---- modes ----

    @Test fun modes_parse_only_an_explicit_true() {
        assertEquals(Modes.OFF, Modes.parse(null))
        assertEquals(Modes.OFF, Modes.parse(ModesResponse()))
        assertEquals(Modes(slides = true), Modes.parse(ModesResponse(slides = true, sourceDoc = false)))
        assertEquals(Modes(sourceDoc = true), Modes.parse(ModesResponse(sourceDoc = true)))
        assertEquals(Modes(true, true), Modes.parse(ModesResponse(true, true)))
    }

    @Test fun modes_404_or_error_or_odd_body_is_both_off() = runBlocking {
        server.enqueue(json("""{"error":"Not found"}""", 404))
        assertEquals(Modes.OFF, BuildModes.fetch(api::getModes))
        server.enqueue(json("""{"slides":"yes","sourceDoc":1}"""))
        assertEquals(Modes.OFF, BuildModes.fetch(api::getModes))
        server.enqueue(json("not json"))
        assertEquals(Modes.OFF, BuildModes.fetch(api::getModes))
        assertEquals(Modes.OFF, BuildModes.fetch { throw IOException("offline") })
    }

    @Test fun modes_true_from_the_server() = runBlocking {
        server.enqueue(json("""{"slides":true,"sourceDoc":true}"""))
        assertEquals(Modes(true, true), BuildModes.fetch(api::getModes))
        assertEquals("/api/projects/modes", server.takeRequest().path)
        server.enqueue(json("""{"slides":false,"sourceDoc":true}"""))
        assertEquals(Modes(slides = false, sourceDoc = true), BuildModes.fetch(api::getModes))
    }

    // ---- request bodies ----

    @Test fun app_requests_are_unchanged_and_slides_requests_carry_the_new_fields() {
        val plain = gson.toJson(GenerateRequest(prompt = "p", userId = "u"))
        assertFalse(plain.contains("outputType")); assertFalse(plain.contains("sourceDoc"))
        assertFalse(gson.toJson(PlanRequest("p")).contains("outputType"))

        val deck = gson.toJson(GenerateRequest(prompt = "p", userId = "u", outputType = "slides", sourceDoc = SourceDoc("a.pdf", "QUJD"),
            approvedPlan = BuildPlan("s", listOf("Intro", "Plan")), planEdited = true))
        assertTrue(deck.contains("\"outputType\":\"slides\""))
        assertTrue(deck.contains("\"sourceDoc\":{\"name\":\"a.pdf\",\"data\":\"QUJD\"}"))
        assertTrue(gson.toJson(PlanRequest("p", "slides")).contains("\"outputType\":\"slides\""))
    }

    // ---- document checks ----

    @Test fun file_checks_by_name_and_size() {
        listOf("a.pdf", "B.PPTX", "c.docx", "d.txt", "notes.md", "data.csv", " x.Pdf ").forEach { assertNull(it, SourceDocRules.check(it, 1000)) }
        listOf("a.doc", "b.ppt", "c.png", "noext", "", null, "pdf").forEach { assertEquals(it, SourceDocRules.Problem.TYPE, SourceDocRules.check(it, 1000)) }
        assertNull(SourceDocRules.check("a.pdf", SourceDocRules.MAX_BYTES))
        assertEquals(SourceDocRules.Problem.TOO_LARGE, SourceDocRules.check("a.pdf", SourceDocRules.MAX_BYTES + 1))
        assertEquals(SourceDocRules.Problem.EMPTY, SourceDocRules.check("a.txt", 0))
        assertNull(SourceDocRules.check("a.txt", null)) // size unknown: checked while reading
        assertEquals(10L * 1024 * 1024, SourceDocRules.MAX_BYTES)
    }

    @Test fun reading_stops_past_the_limit() {
        assertArrayEquals(ByteArray(10) { 1 }, SourceDocReader.capped(ByteArrayInputStream(ByteArray(10) { 1 }), max = 10))
        assertNull(SourceDocReader.capped(ByteArrayInputStream(ByteArray(11)), max = 10))
        assertEquals(0, SourceDocReader.capped(ByteArrayInputStream(ByteArray(0)))!!.size)
    }

    @Test fun server_codes_map_to_the_localized_strings() {
        assertEquals(R.string.source_doc_err_type, SourceDocRules.message(SourceDocRules.problemForCode("source_type")!!))
        assertEquals(R.string.source_doc_err_too_large, SourceDocRules.message(SourceDocRules.problemForCode("source_too_large")!!))
        assertEquals(R.string.source_doc_err_unreadable, SourceDocRules.message(SourceDocRules.problemForCode("source_unreadable")!!))
        assertEquals(R.string.source_doc_err_unreadable, SourceDocRules.message(SourceDocRules.problemForCode("source_missing")!!))
        assertEquals(R.string.source_doc_err_empty, SourceDocRules.message(SourceDocRules.problemForCode("source_empty")!!))
        assertNull(SourceDocRules.problemForCode("plan_unavailable"))
        assertNull(SourceDocRules.problemForCode(null))
        assertEquals("source_too_large", PlanRetry.codeOf("""{"error":"That document is too large.","code":"source_too_large"}"""))
    }

    @Test fun slides_server_text_maps_to_the_localized_strings() {
        assertEquals(R.string.slides_err_build, SlidesText.resFor("The slides could not be made. Please try again."))
        assertEquals(R.string.slides_err_change, SlidesText.resFor("Could not apply the change to the slides. Please try again."))
        assertEquals(R.string.slides_err_pdf, SlidesText.resFor(" The PDF could not be made right now. Please try again. "))
        assertEquals(R.string.slides_err_not_deck, SlidesText.resFor("This project is not a slide deck"))
        assertNull(SlidesText.resFor("Build failed"))
        assertNull(SlidesText.resFor(null))
    }

    // ---- deck files ----

    @Test fun deck_download_results() = runBlocking {
        val repo = SlidesRepository(api)
        server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "application/pdf").setBody("%PDF-1.4"))
        val out = ByteArrayOutputStream()
        assertEquals(SlidesResult.OK, repo.download("p1", SlidesFormat.PDF, out))
        assertEquals("%PDF-1.4", out.toString())
        val req = server.takeRequest()
        assertEquals("/api/projects/p1/slides.pdf", req.path)
        assertEquals("Bearer tok", req.getHeader("Authorization"))

        server.enqueue(json("""{"error":"The PDF could not be made right now. Please try again.","code":"pdf_failed"}""", 502))
        assertEquals(SlidesResult.PDF_FAILED, repo.download("p1", SlidesFormat.PDF, ByteArrayOutputStream()))
        server.enqueue(json("""{"error":"Busy","code":"busy"}""", 503))
        assertEquals(SlidesResult.PDF_FAILED, repo.download("p1", SlidesFormat.PDF, ByteArrayOutputStream()))
        server.enqueue(json("""{"error":"This project is not a slide deck","code":"not_a_deck"}""", 404))
        assertEquals(SlidesResult.NOT_DECK, repo.download("p1", SlidesFormat.PPTX, ByteArrayOutputStream()))
        assertEquals("/api/projects/p1/slides.pdf", server.takeRequest().path)
        server.takeRequest()
        assertEquals("/api/projects/p1/slides.pptx", server.takeRequest().path)
        server.enqueue(json("""{"error":"x","code":"server_error"}""", 500))
        assertEquals(SlidesResult.FAILED, repo.download("p1", SlidesFormat.PPTX, ByteArrayOutputStream()))
    }

    @Test fun is_deck() = runBlocking {
        val repo = SlidesRepository(api)
        server.enqueue(json("""{"success":true,"isDeck":true,"slides":6,"title":"Q3"}"""))
        assertEquals(true, repo.isDeck("p1"))
        assertEquals("/api/projects/p1/slides", server.takeRequest().path)
        server.enqueue(json("""{"success":true,"isDeck":false}"""))
        assertEquals(false, repo.isDeck("p1"))
        server.enqueue(json("""{"error":"Not found"}""", 404)) // slides off on the server: the route steps aside
        assertEquals(false, repo.isDeck("p1"))
        server.enqueue(json("""{"error":"x"}""", 500))
        assertNull(repo.isDeck("p1"))
    }

    @Test fun deck_file_names() {
        assertEquals("q3-review.pptx", SlidesRepository.fileName("Q3 Review!", SlidesFormat.PPTX))
        assertEquals("slides.pdf", SlidesRepository.fileName(null, SlidesFormat.PDF))
        assertEquals("slides.pdf", SlidesRepository.fileName("../..", SlidesFormat.PDF))
    }
}
