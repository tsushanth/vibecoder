package com.kreativekoala.vibecoder.util

/**
 * The real stages of a build, as the server reports them (`stage` from GET api/projects/{id}/progress, or on the build stream):
 * queued, generating, checking, repairing. Nothing here is timed: a step moves only when the build does. A missing or unknown
 * stage (an older server) is "working": no steps are shown then, only that the build is working. Same rules as the website
 * (web/src/lib/buildStage.ts).
 */
object BuildStages {
    const val WORKING = "working"
    private val KNOWN = listOf("queued", "generating", "checking", "repairing")

    enum class Step { Queued, Generating, Checking, Repairing, Done }
    enum class State { Done, Active, Stopped, Todo }
    enum class Outcome { Building, Ready, Failed }

    /** A stage from the server; anything missing or unknown (old phase names included) is [WORKING]. */
    fun read(raw: String?): String = raw?.trim()?.lowercase()?.takeIf { it in KNOWN } ?: WORKING

    /**
     * The steps to show. The repair step appears only once a repair has happened; a check after it stays on the repair step (it is
     * checking the fix). A finished build shows the steps it went through.
     */
    fun steps(stage: String, repaired: Boolean, outcome: Outcome): List<Pair<Step, State>> {
        val s = read(stage)
        if (s == WORKING) return emptyList()
        val keys = buildList {
            add(Step.Queued); add(Step.Generating); add(Step.Checking)
            if (repaired || s == "repairing") add(Step.Repairing)
            add(Step.Done)
        }
        var current = when (s) { "queued" -> Step.Queued; "generating" -> Step.Generating; "checking" -> Step.Checking; else -> Step.Repairing }
        if (current == Step.Checking && repaired) current = Step.Repairing
        val at = keys.indexOf(current)
        if (outcome == Outcome.Ready) return (keys.take(at + 1) + Step.Done).map { it to State.Done }
        return keys.mapIndexed { i, k ->
            k to when {
                i < at -> State.Done
                i == at -> if (outcome == Outcome.Failed) State.Stopped else State.Active
                else -> State.Todo
            }
        }
    }
}
