package com.kreativekoala.vibecoder.data.repository

import com.kreativekoala.vibecoder.data.model.AppVersion
import com.kreativekoala.vibecoder.data.model.SseEvent
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class TweakRecoveryTest {
    private val lost = SseEvent.Error("Software caused connection abort", connectionLost = true)
    private fun version(sha: String, message: String) = AppVersion(sha = sha, message = message)
    private val first = version("a", "Initial")
    private val change = version("b", "Tweak: add dark mode")

    /** Answers in turn; the last one repeats. null stands for "could not be read". */
    private fun <T> answers(vararg list: T?): suspend () -> T? {
        var i = 0
        return { list[minOf(i++, list.size - 1)] }
    }

    private suspend fun run(event: SseEvent, versions: suspend () -> List<AppVersion>?, bundle: suspend () -> String? = { "NEW" }) =
        TweakRecovery.recovering(flowOf(event), versions, bundle).toList()

    @Test fun aResultOrAServerErrorPassesThroughUntouched() = runTest {
        for (e in listOf(SseEvent.Result(bundle = "B"), SseEvent.Error("limit reached"))) {
            assertEquals(listOf(e), run(e, answers(listOf(first), listOf(change, first))))
        }
        assertEquals(0L, currentTime)
    }

    @Test fun aLostConnectionBecomesTheResultWhenTheNewVersionLands() = runTest {
        val out = run(lost, answers(listOf(first), listOf(first), null, listOf(change, first)))
        assertEquals(listOf(SseEvent.Result(bundle = "NEW")), out)
        assertEquals(2 * TweakRecovery.POLL_MS + TweakRecovery.SETTLE_MS, currentTime)
    }

    @Test fun theFirstChangeOfAProjectWithNoHistoryYetCounts() = runTest {
        assertEquals(listOf(SseEvent.Result(bundle = "NEW")), run(lost, answers(emptyList(), listOf(change, first))))
    }

    @Test fun withNoNewVersionTheErrorIsShownAfterWaiting() = runTest {
        assertEquals(listOf(lost), run(lost, answers(listOf(change, first))))
        assertEquals(TweakRecovery.GIVE_UP_MS, currentTime)
    }

    @Test fun aVersionThatIsNotAChangeDoesNotCount() = runTest {
        assertEquals(listOf(lost), run(lost, answers(listOf(first), listOf(version("c", "Revert to a"), first))))
    }

    @Test fun withoutKnowingWhatExistedBeforeNothingIsClaimed() = runTest {
        assertEquals(listOf(lost), run(lost, answers(null, listOf(change, first))))
        assertEquals(0L, currentTime)
    }

    @Test fun theAppIsAskedForUntilItCanBeFetched() = runTest {
        var tries = 0
        val out = run(lost, answers(listOf(first), listOf(change, first)), { if (tries++ < 2) throw IOException("still offline") else "NEW" })
        assertEquals(listOf(SseEvent.Result(bundle = "NEW")), out)
    }
}
