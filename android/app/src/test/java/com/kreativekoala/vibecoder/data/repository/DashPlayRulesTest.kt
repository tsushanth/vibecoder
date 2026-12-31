package com.kreativekoala.vibecoder.data.repository

import com.google.gson.Gson
import com.google.gson.JsonParser
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.AabKey
import com.kreativekoala.vibecoder.data.model.DataFile
import com.kreativekoala.vibecoder.data.model.GenerateRequest
import com.kreativekoala.vibecoder.data.model.ModesResponse
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.StringReader

class DashPlayRulesTest {
    @get:Rule val tmp = TemporaryFolder()
    private val gson = Gson()

    // ---------- modes gating ----------

    @Test fun modes_only_an_explicit_true_turns_dashboards_and_play_on() {
        assertEquals(Modes.OFF, Modes.parse(null))
        assertEquals(Modes.OFF, Modes.parse(ModesResponse()))
        val m = Modes.parse(ModesResponse(dataDash = true, aabExport = false))
        assertTrue(m.dataDash); assertFalse(m.aabExport); assertFalse(m.slides)
        assertTrue(Modes.parse(gson.fromJson("""{"slides":true,"aabExport":true}""", ModesResponse::class.java)).aabExport)
        // an older server without the fields: both off
        assertFalse(Modes.parse(gson.fromJson("""{"slides":true,"sourceDoc":true,"quickEdit":true}""", ModesResponse::class.java)).dataDash)
        assertTrue(Modes.ALL.dataDash && Modes.ALL.aabExport)
    }

    @Test fun modes_any_failure_is_off() = runTest {
        assertEquals(Modes.OFF, BuildModes.fetch { throw java.io.IOException("offline") })
        assertTrue(BuildModes.fetch { ModesResponse(dataDash = true) }.dataDash)
    }

    // ---------- dashboard: request building and error mapping ----------

    @Test fun dashboard_build_request_carries_output_type_and_the_file() {
        val json = JsonParser.parseString(gson.toJson(GenerateRequest(prompt = "sales", userId = "u", outputType = DashRules.OUTPUT_DASHBOARD,
            dataFile = DataFile("sales.csv", "YSxiCjEsMgo=")))).asJsonObject
        assertEquals("dashboard", json["outputType"].asString)
        assertEquals("sales.csv", json["dataFile"].asJsonObject["name"].asString)
        assertEquals("YSxiCjEsMgo=", json["dataFile"].asJsonObject["data"].asString)
        // an app build leaves both out
        val app = JsonParser.parseString(gson.toJson(GenerateRequest(prompt = "x", userId = "u"))).asJsonObject
        assertFalse(app.has("dataFile")); assertFalse(app.has("outputType"))
    }

    @Test fun replace_request_shape() {
        val json = JsonParser.parseString(gson.toJson(com.kreativekoala.vibecoder.data.model.DataReplaceRequest(DataFile("new.xlsx", "AAAA")))).asJsonObject
        assertEquals(setOf("dataFile"), json.keySet())
        assertEquals(setOf("name", "data"), json["dataFile"].asJsonObject.keySet())
    }

    @Test fun dashboard_file_checks_before_sending() {
        assertNull(DashRules.check("sales.CSV", 100))
        assertNull(DashRules.check("book.xlsx", null))
        assertNull(DashRules.check("t.tsv", 1))
        assertEquals(DashRules.Problem.TYPE, DashRules.check("book.xls", 100))
        assertEquals(DashRules.Problem.TYPE, DashRules.check(null, 100))
        assertEquals(DashRules.Problem.TOO_LARGE, DashRules.check("a.csv", 5L * 1024 * 1024 + 1))
        assertEquals(DashRules.Problem.EMPTY, DashRules.check("a.csv", 0))
    }

    @Test fun every_server_code_has_its_line() {
        val cases = mapOf(
            "data_missing" to R.string.dash_file_err_unreadable,
            "data_type" to R.string.dash_file_err_type,
            "data_too_large" to R.string.dash_file_err_too_large,
            "data_unreadable" to R.string.dash_file_err_unreadable,
            "data_empty" to R.string.dash_file_err_empty,
            "data_too_many_rows" to R.string.dash_file_err_too_many_rows,
            "data_too_many_columns" to R.string.dash_file_err_too_many_columns,
            "data_too_big" to R.string.dash_file_err_too_big,
            "columns_changed" to R.string.dash_file_err_columns_changed,
            "not_a_dashboard" to R.string.dash_err_not_dashboard,
            "save_failed" to R.string.dash_err_save
        )
        cases.forEach { (code, res) -> assertEquals(code, res, DashRules.message(DashRules.problemForCode(code)!!)) }
        assertNull(DashRules.problemForCode("rate_limited"))
        assertEquals(R.string.dash_file_err_missing, DashRules.message(DashRules.Problem.MISSING))
    }

    @Test fun replace_failures_without_a_known_code() {
        assertEquals(DashRules.Problem.TOO_LARGE, DashRules.replaceProblem(413, null))
        assertEquals(DashRules.Problem.SAVE, DashRules.replaceProblem(503, "busy"))
        assertEquals(DashRules.Problem.SAVE, DashRules.replaceProblem(null, null))
        assertEquals(DashRules.Problem.COLUMNS_CHANGED, DashRules.replaceProblem(409, "columns_changed"))
    }

    @Test fun server_english_lines_are_translated() {
        assertEquals(R.string.dash_err_build, DashRules.resForServerLine(" The dashboard could not be made. Please try again. "))
        assertEquals(R.string.dash_err_change, DashRules.resForServerLine("Could not apply the change to the dashboard. Please try again."))
        assertNull(DashRules.resForServerLine("Something else"))
    }

    // ---------- Google Play: rules, request building, error mapping ----------

    @Test fun package_names_follow_the_server_rules() {
        val def = "com.vibebuild.app.a1b2c3"
        assertNull(PlayRules.packageProblem("com.yourname.app", def))
        assertNull(PlayRules.packageProblem("com.my_name.app2", def))
        assertNull(PlayRules.packageProblem(def, def)) // the project's own default
        assertEquals(PlayRules.Problem.PACKAGE_FORMAT, PlayRules.packageProblem("app", def))
        assertEquals(PlayRules.Problem.PACKAGE_FORMAT, PlayRules.packageProblem("Com.Name.App", def))
        assertEquals(PlayRules.Problem.PACKAGE_FORMAT, PlayRules.packageProblem("com.2name.app", def))
        assertEquals(PlayRules.Problem.PACKAGE_FORMAT, PlayRules.packageProblem("com.class.app", def))
        assertEquals(PlayRules.Problem.PACKAGE_FORMAT, PlayRules.packageProblem("", def))
        assertEquals(PlayRules.Problem.PACKAGE_FORMAT, PlayRules.packageProblem("com." + "a".repeat(100), def))
        assertEquals(PlayRules.Problem.PACKAGE_RESERVED, PlayRules.packageProblem("com.vibebuild.mine", def))
        assertEquals(PlayRules.Problem.PACKAGE_EXAMPLE, PlayRules.packageProblem("com.example.app", def))
    }

    @Test fun key_file_checks() {
        assertNull(PlayRules.keyFileProblem("upload-key.jks", 2500))
        assertNull(PlayRules.keyFileProblem("Release.KEYSTORE", null))
        assertNull(PlayRules.keyFileProblem("k.p12", 10))
        assertEquals(PlayRules.Problem.KEY_TYPE, PlayRules.keyFileProblem("key.txt", 10))
        assertEquals(PlayRules.Problem.KEY_TYPE, PlayRules.keyFileProblem(null, 10))
        assertEquals(PlayRules.Problem.KEY_SIZE, PlayRules.keyFileProblem("k.jks", 0))
        assertEquals(PlayRules.Problem.KEY_SIZE, PlayRules.keyFileProblem("k.jks", 64L * 1024 + 1))
    }

    @Test fun first_release_body_has_the_package_and_no_key() {
        val json = JsonParser.parseString(gson.toJson(PlayRules.body(" com.me.app ", locked = false, key = null))).asJsonObject
        assertEquals(setOf("packageName"), json.keySet())
        assertEquals("com.me.app", json["packageName"].asString)
    }

    @Test fun update_body_has_the_key_and_no_package_once_locked() {
        val body = PlayRules.body("com.me.app", locked = true, key = AabKey("QUJD", "secret1", "  "))
        val json = JsonParser.parseString(gson.toJson(body)).asJsonObject
        assertEquals(setOf("key"), json.keySet())
        val k = json["key"].asJsonObject
        assertEquals("QUJD", k["jks"].asString)
        assertEquals("secret1", k["password"].asString)
        assertEquals("upload", k["alias"].asString) // blank alias = the default
        assertFalse(body.toString().contains("secret1")) // never printable
        assertFalse(body.key.toString().contains("QUJD"))
    }

    @Test fun play_codes_map_to_lines() {
        val cases = mapOf(
            "package_format" to R.string.play_err_package_format,
            "package_reserved" to R.string.play_err_package_reserved,
            "package_example" to R.string.play_err_package_example,
            "package_locked" to R.string.play_err_package_locked,
            "key_invalid" to R.string.play_err_key_invalid,
            "no_host" to R.string.play_err_no_host,
            "busy" to R.string.play_err_busy,
            "rate_limited" to R.string.play_err_busy,
            "build_failed" to R.string.play_err_failed,
            "no_bundle" to R.string.play_err_failed,
            "auth_required" to R.string.play_err_failed
        )
        cases.forEach { (code, res) -> assertEquals(code, res, PlayRules.message(PlayRules.problemForCode(code))) }
        assertEquals(PlayRules.Problem.BUSY, PlayExportRepository.refusalFor(503, null))
        assertEquals(PlayRules.Problem.KEY_INVALID, PlayExportRepository.refusalFor(400, "key_invalid"))
        assertEquals(PlayRules.Problem.FAILED, PlayExportRepository.refusalFor(404, null)) // switch off
    }

    @Test fun answer_zip_is_written_to_the_temp_file() {
        val out = tmp.root.resolve("p.first.zip")
        val zip = byteArrayOf(0x50, 0x4b, 3, 4, 9, 9)
        val b64 = java.util.Base64.getEncoder().encodeToString(zip)
        val r = PlayExportRepository.readAnswer(
            StringReader("""{"success":true,"kind":"update","file":"$b64","fileName":"My-App-google-play.zip","versionCode":3,"targetSdk":35}"""),
            out, decode = { java.util.Base64.getDecoder().decode(it) }
        )
        assertEquals(PlayExportResult.Ok("update", "My-App-google-play.zip", 6), r)
        assertArrayEquals(zip, out.readBytes())
    }

    @Test fun answer_without_a_file_fails_and_leaves_nothing() {
        val out = tmp.root.resolve("p.first.zip").apply { writeText("old") }
        val r = PlayExportRepository.readAnswer(StringReader("""{"success":false}"""), out, decode = { java.util.Base64.getDecoder().decode(it) })
        assertEquals(PlayExportResult.Refused(PlayRules.Problem.FAILED), r)
        assertFalse(out.exists())
    }

    @Test fun odd_file_names_are_replaced() {
        assertEquals("app-google-play.zip", PlayRules.safeFileName("../x.zip"))
        assertEquals("app-google-play.zip", PlayRules.safeFileName(null))
        assertEquals("Notes-google-play.zip", PlayRules.safeFileName("Notes-google-play.zip"))
    }
}
