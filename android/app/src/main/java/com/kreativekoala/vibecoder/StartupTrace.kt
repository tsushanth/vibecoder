package com.kreativekoala.vibecoder

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Times each step of Application.onCreate, so a slow start or launch ANR can be traced to a step.
 * Holds fixed step names and milliseconds only, never user data. No disk or network work on the caller's thread.
 */
class StartupTrace(private val clock: () -> Long) {
    private val done = mutableListOf<Pair<String, Long>>()
    private var current: String? = null
    private var since = 0L
    private val finished = CountDownLatch(1)

    /** Ends the step before this one and starts [name]. */
    @Synchronized fun step(name: String) {
        endCurrent()
        current = name
    }

    /** Ends the last step, stops the watch and returns all timings. */
    @Synchronized fun finish(): String {
        endCurrent()
        current = null
        finished.countDown()
        return timings()
    }

    /**
     * Calls [onSlow] once, on a background thread, if [finish] has not been called within [limitMs]: the main thread may never get
     * there (ANR), so it cannot be the one to report. Gives the step still running and the timings so far.
     */
    fun watch(limitMs: Long, onSlow: (step: String, context: Map<String, String>) -> Unit): Thread =
        thread(isDaemon = true, name = "startup-watch") {
            if (!finished.await(limitMs, TimeUnit.MILLISECONDS)) {
                running()?.let { (step, context) -> onSlow(step, context) }
            }
        }

    @Synchronized private fun running(): Pair<String, Map<String, String>>? =
        current?.let { it to mapOf("step" to it, "step_ms" to (clock() - since).toString(), "done_steps" to timings()) }

    private fun endCurrent() {
        val now = clock()
        current?.let { done += it to now - since }
        since = now
    }

    companion object {
        /** onCreate still running after this long counts as a slow start (as ClearVoice, echonote #174). */
        const val SLOW_MS = 2_000L
    }

    // Slowest first, so a shortened report still has the steps that matter.
    private fun timings() = done.sortedByDescending { it.second }.joinToString(",") { "${it.first}=${it.second}" }
}
