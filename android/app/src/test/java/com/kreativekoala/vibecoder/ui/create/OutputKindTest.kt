package com.kreativekoala.vibecoder.ui.create

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class OutputKindTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun bundle(vararg names: String): File = tmp.newFolder().also { d -> (listOf("index.html") + names).forEach { File(d, it).writeText("x") } }

    @Test fun saved_kind_round_trips() {
        OutputKind.entries.forEach { assertEquals(it, OutputKind.fromKey(it.key)) }
        assertEquals(OutputKind.DASHBOARD, OutputKind.of(slides = true, dash = true))
        assertEquals(OutputKind.SLIDES, OutputKind.of(slides = true, dash = false))
        assertEquals(OutputKind.APP, OutputKind.of(slides = false, dash = false))
    }

    @Test fun the_bundle_files_decide_when_nothing_was_saved() {
        assertEquals(OutputKind.SLIDES, OutputKind.decide(null, bundle("deck.json")))
        assertEquals(OutputKind.DASHBOARD, OutputKind.decide(null, bundle("dashboard.json", "data.json")))
        assertEquals(OutputKind.APP, OutputKind.decide(null, bundle("data.json"))) // data alone is not a dashboard
        assertEquals(OutputKind.APP, OutputKind.decide(null, bundle("app.js")))
    }

    @Test fun the_bundle_wins_over_a_saved_app_and_the_saved_kind_covers_a_missing_bundle() {
        assertEquals(OutputKind.SLIDES, OutputKind.decide("app", bundle("deck.json")))
        assertEquals(OutputKind.SLIDES, OutputKind.decide("slides", null))
        assertEquals(OutputKind.DASHBOARD, OutputKind.decide("dashboard", bundle("app.js"))) // a bundle with no marker keeps the saved kind
        assertEquals(OutputKind.APP, OutputKind.decide("nonsense", null))
        assertEquals(OutputKind.APP, OutputKind.decide(null, File(tmp.root, "missing")))
    }
}
