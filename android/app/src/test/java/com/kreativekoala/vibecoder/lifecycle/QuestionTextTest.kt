package com.kreativekoala.vibecoder.lifecycle

import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.lifecycle.chipRes
import com.kreativekoala.vibecoder.ui.lifecycle.questionRes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** Every moment has its own question text and every answer its own label (the text exists in all shipped languages: LocaleResourceParityTest). */
class QuestionTextTest {
    @Test fun `each moment has its own question`() {
        val res = Moment.ALL.map { questionRes(it) }
        assertEquals(Moment.ALL.size, res.toSet().size)
        assertEquals(R.string.lc_q_return, questionRes(Moment.RETURN))
        assertEquals(R.string.lc_q_build_slow, questionRes(Moment.BUILD_SLOW))
    }

    @Test fun `each answer has its own label and only other uses the generic one`() {
        val all = (PromptSpecs.FAILURE_CHIPS + PromptSpecs.RETURN_CHIPS).distinct()
        for (c in all) {
            if (c == "other") assertEquals(R.string.lc_o_other, chipRes(c)) else assertNotEquals(c, R.string.lc_o_other, chipRes(c))
        }
        assertEquals(all.size, all.map { chipRes(it) }.toSet().size)
    }
}
