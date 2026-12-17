package com.kreativekoala.vibecoder.ui.publish

import com.google.gson.Gson
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.BuildLimitsResponse
import com.kreativekoala.vibecoder.data.model.SecurityCheckResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PublishInfoTest {
    private val gson = Gson()
    private fun check(json: String) = gson.fromJson(json, SecurityCheckResponse::class.java)
    private fun limits(json: String) = gson.fromJson(json, BuildLimitsResponse::class.java)

    @Test fun noFindingsIsAnEmptyList() {
        assertEquals(emptyList<SecurityFinding>(), PublishSafety.findings(check("""{"findings":[],"checked":true}""")))
    }

    @Test fun eachKindIsOneLineInCardOrder() {
        val r = check("""{"findings":[{"kind":"anyone_can_delete","file":null},{"kind":"secret_in_code","file":"app.js"},
            {"kind":"secret_in_code","file":"index.html"},{"kind":"public_admin","file":"index.html"}],"checked":true}""")
        assertEquals(
            listOf(SecurityFinding.PUBLIC_ADMIN, SecurityFinding.SECRET_IN_CODE, SecurityFinding.ANYONE_CAN_DELETE),
            PublishSafety.findings(r)
        )
    }

    @Test fun unknownKindsAreSkippedButNeverTurnIntoNoFindings() {
        assertEquals(listOf(SecurityFinding.PUBLIC_ADMIN), PublishSafety.findings(check("""{"findings":[{"kind":"new_thing"},{"kind":"public_admin"}],"checked":true}""")))
        assertNull(PublishSafety.findings(check("""{"findings":[{"kind":"new_thing"}],"checked":true}""")))
    }

    @Test fun noAnswerOrNotCheckedHidesTheLine() {
        assertNull(PublishSafety.findings(null))
        assertNull(PublishSafety.findings(check("""{"findings":[]}""")))
        assertNull(PublishSafety.findings(check("""{"error":"check_unavailable"}""")))
    }

    @Test fun findingTexts() {
        assertEquals(R.string.publish_security_public_admin, PublishSafety.textRes(SecurityFinding.PUBLIC_ADMIN))
        assertEquals(R.string.publish_security_secret_in_code, PublishSafety.textRes(SecurityFinding.SECRET_IN_CODE))
        assertEquals(R.string.publish_security_anyone_can_delete, PublishSafety.textRes(SecurityFinding.ANYONE_CAN_DELETE))
    }

    @Test fun limitsFromTheContractExample() {
        val r = limits("""{"builds":{"used":1,"limit":30,"left":29,"resetsAt":"2026-12-17T00:00:00Z"},"changesPerProject":50,"allFree":true}""")
        assertEquals(BuildLimitsLine.Left(29, 30), BuildLimitsLine.from(r))
        assertEquals(50, r.changesPerProject)
    }

    @Test fun limitsWorkOutLeftFromUsedAndStayInRange() {
        assertEquals(BuildLimitsLine.Left(25, 30), BuildLimitsLine.from(limits("""{"builds":{"used":5,"limit":30}}""")))
        assertEquals(BuildLimitsLine.Left(0, 30), BuildLimitsLine.from(limits("""{"builds":{"used":31,"limit":30}}""")))
        assertEquals(BuildLimitsLine.Left(30, 30), BuildLimitsLine.from(limits("""{"builds":{"left":45,"limit":30}}""")))
    }

    @Test fun limitsHiddenWhenTheAnswerIsMissingOrOdd() {
        assertNull(BuildLimitsLine.from(null))
        assertNull(BuildLimitsLine.from(limits("""{"error":"unauthorized"}""")))
        assertNull(BuildLimitsLine.from(limits("""{"builds":{"used":1}}""")))
        assertNull(BuildLimitsLine.from(limits("""{"builds":{"used":1,"limit":0,"left":0}}""")))
        assertNull(BuildLimitsLine.from(limits("""{"builds":{"limit":30}}""")))
    }

    @Test fun linkMatchesTheServersAddress() {
        assertEquals("https://lunch-poll-ab12.vibebuild.cc", PublishLink.forSubdomain("lunch-poll-ab12"))
    }
}
