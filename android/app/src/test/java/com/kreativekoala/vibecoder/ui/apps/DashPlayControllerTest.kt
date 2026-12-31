package com.kreativekoala.vibecoder.ui.apps

import com.kreativekoala.vibecoder.data.model.AabExportRequest
import com.kreativekoala.vibecoder.data.model.DataFile
import com.kreativekoala.vibecoder.data.repository.DashApi
import com.kreativekoala.vibecoder.data.repository.DashReplaceResult
import com.kreativekoala.vibecoder.data.repository.DashRules
import com.kreativekoala.vibecoder.data.repository.PlayApi
import com.kreativekoala.vibecoder.data.repository.PlayExportResult
import com.kreativekoala.vibecoder.data.repository.PlayInfo
import com.kreativekoala.vibecoder.data.repository.PlayRules
import com.kreativekoala.vibecoder.ui.apps.dash.DashController
import com.kreativekoala.vibecoder.ui.apps.play.PlayController
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File

@OptIn(ExperimentalCoroutinesApi::class)
class DashPlayControllerTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = TestScope(UnconfinedTestDispatcher())

    // ---------- dashboard ----------

    private class FakeDash(var dash: Boolean?, var result: DashReplaceResult = DashReplaceResult.Ok("bundle")) : DashApi {
        var asked = 0
        val sent = mutableListOf<DataFile>()
        override suspend fun isDashboard(projectId: String): Boolean? { asked++; return dash }
        override suspend fun replace(projectId: String, file: DataFile): DashReplaceResult { sent += file; return result }
    }

    @Test fun dash_hidden_while_the_switch_is_off() {
        val api = FakeDash(true)
        val c = DashController(api, scope) { false }
        c.bind("p", known = true)
        assertFalse(c.state.value.isDashboard)
        assertEquals(0, api.asked)
    }

    @Test fun dash_shown_for_a_dashboard_only() {
        assertTrue(DashController(FakeDash(true), scope) { true }.also { it.bind("p") }.state.value.isDashboard)
        assertFalse(DashController(FakeDash(false), scope) { true }.also { it.bind("p") }.state.value.isDashboard)
        assertFalse(DashController(FakeDash(null), scope) { true }.also { it.bind("p") }.state.value.isDashboard)
        val known = FakeDash(false)
        assertTrue(DashController(known, scope) { true }.also { it.bind("p", known = true) }.state.value.isDashboard)
        assertEquals(0, known.asked) // just built as one: not asked
    }

    @Test fun replace_data_done_note_and_errors() {
        val api = FakeDash(true)
        val c = DashController(api, scope) { true }
        c.bind("p")
        c.replace("p", DataFile("q4.csv", "YQ=="))
        assertEquals("q4.csv", c.state.value.replacedName)
        assertEquals("bundle", c.state.value.newBundle)
        assertFalse(c.state.value.replacing)
        c.bundleTaken(); assertNull(c.state.value.newBundle)
        api.result = DashReplaceResult.Refused(DashRules.Problem.COLUMNS_CHANGED)
        c.replace("p", DataFile("other.csv", "YQ=="))
        assertEquals(DashRules.Problem.COLUMNS_CHANGED, c.state.value.problem)
        assertNull(c.state.value.replacedName)
        c.refused(DashRules.Problem.TYPE)
        assertEquals(DashRules.Problem.TYPE, c.state.value.problem)
        assertEquals(2, api.sent.size)
    }

    // ---------- Google Play ----------

    private class FakePlay(var info: PlayInfo?, var result: PlayExportResult = PlayExportResult.Ok("first", "App-google-play.zip", 4)) : PlayApi {
        val bodies = mutableListOf<AabExportRequest>()
        override suspend fun info(projectId: String) = info
        override suspend fun export(projectId: String, body: AabExportRequest, out: File): PlayExportResult {
            bodies += body
            if (result is PlayExportResult.Ok) out.apply { parentFile?.mkdirs() }.writeBytes(byteArrayOf(0x50, 0x4b, 3, 4))
            return result
        }
    }

    private fun temp(id: String, kind: String) = File(tmp.root, "$id.$kind.zip")

    @Before fun encoder() { PlayController.encode = { java.util.Base64.getEncoder().encodeToString(it) } }

    private fun play(api: FakePlay, offered: Boolean = true) = PlayController(api, scope, ::temp) { offered }.also { it.bind("p") }

    @Test fun play_hidden_while_the_switch_is_off() {
        assertFalse(play(FakePlay(null), offered = false).state.value.offered)
        assertTrue(play(FakePlay(null)).state.value.offered)
    }

    @Test fun play_info_prefills_the_package_and_locks_to_update() {
        val c = play(FakePlay(PlayInfo("com.me.app", locked = true, defaultPackage = "com.vibebuild.app.x")))
        c.open()
        assertEquals("com.me.app", c.state.value.packageName)
        assertTrue(c.state.value.update)
        val failed = play(FakePlay(null)).apply { open() }
        assertTrue(failed.state.value.infoFailed)
    }

    @Test fun first_release_checks_the_package_then_asks_to_save_and_cleans_up() {
        val api = FakePlay(PlayInfo("com.vibebuild.app.x", locked = false, defaultPackage = "com.vibebuild.app.x"))
        val c = play(api)
        c.open()
        c.setPackage("com.example.app"); c.submit()
        assertEquals(PlayRules.Problem.PACKAGE_EXAMPLE, c.state.value.problem)
        assertTrue(api.bodies.isEmpty())
        c.setPackage("com.me.app"); c.submit()
        assertEquals("com.me.app", api.bodies.single().packageName)
        assertNull(api.bodies.single().key)
        assertEquals("App-google-play.zip", c.state.value.askSave)
        assertTrue(c.state.value.info!!.locked)
        assertTrue(temp("p", "first").exists())
        c.saveAsked()
        val out = ByteArrayOutputStream()
        c.saveTo("p") { out }
        assertEquals(4, out.size())
        assertFalse(temp("p", "first").exists()) // no copy kept
        assertEquals("first", c.state.value.doneKind)
    }

    @Test fun a_cancelled_save_is_offered_again_without_a_new_build_and_close_deletes_it() {
        val api = FakePlay(PlayInfo("com.me.app", locked = false, defaultPackage = null))
        val c = play(api)
        c.open(); c.submit(); c.saveAsked() // the person cancelled the dialog
        c.submit()
        assertEquals(1, api.bodies.size)
        assertNotNull(c.state.value.askSave)
        c.close()
        assertFalse(temp("p", "first").exists())
    }

    @Test fun update_needs_key_and_password_and_clears_them_after_the_request() {
        val api = FakePlay(PlayInfo("com.me.app", locked = true, defaultPackage = null), PlayExportResult.Refused(PlayRules.Problem.KEY_INVALID))
        val c = play(api)
        c.open()
        c.submit()
        assertEquals(PlayRules.Problem.KEY_MISSING, c.state.value.problem)
        c.keyPicked("notes.txt", 10, byteArrayOf(1))
        assertEquals(PlayRules.Problem.KEY_TYPE, c.state.value.problem)
        c.keyPicked("upload-key.jks", 3, byteArrayOf(1, 2, 3))
        assertEquals("upload-key.jks", c.state.value.keyName)
        c.submit()
        assertEquals(PlayRules.Problem.PASSWORD_MISSING, c.state.value.problem)
        c.setPassword("hunter22"); c.setAlias("")
        c.submit()
        val sent = api.bodies.single()
        assertNull(sent.packageName) // locked: not sent
        assertEquals("AQID", sent.key!!.jks)
        assertEquals("hunter22", sent.key!!.password)
        assertEquals("upload", sent.key!!.alias)
        assertEquals(PlayRules.Problem.KEY_INVALID, c.state.value.problem)
        assertEquals("", c.state.value.password) // cleared after the request
        assertNull(c.state.value.keyName)
        assertFalse(c.state.value.toString().contains("hunter22"))
        c.submit() // the key is gone too: attach it again
        assertEquals(PlayRules.Problem.KEY_MISSING, c.state.value.problem)
        assertFalse(temp("p", "update").exists())
    }

    @Test fun a_failed_save_says_so() {
        val c = play(FakePlay(PlayInfo("com.me.app", locked = true, defaultPackage = null)))
        c.open(); c.submit()
        c.saveTo("p") { null }
        assertEquals(PlayRules.Problem.FAILED, c.state.value.problem)
        assertFalse(temp("p", "first").exists())
    }
}
