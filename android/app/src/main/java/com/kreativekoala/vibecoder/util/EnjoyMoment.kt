package com.kreativekoala.vibecoder.util

/**
 * When a finished action's "Enjoying?" moment (EnjoyPrompt, onSuccess) may run (owner 2026-12-29: "show it after activation or any
 * action", while the person is looking at the result, never mid-share or mid-wait).
 *
 * A success is remembered as a [Pending] moment and runs only once the result screen is in front of the person and calm for
 * [DWELL_MS]: the screen is resumed and its window has focus (no share sheet, browser, installer, dialog or sheet on top), nothing
 * is running (build, change, publish, save, export), and no app dialog is open. A finished build (activation) needs the preview
 * of that build on screen; a change, publish or export needs the screen that shows its result (the preview, the finished build
 * thread, or the app's project page). A success that hands the person to another app (the APK export opens the browser's download
 * and install flow) also waits until the person has come back: [Pending.awaitingReturn] clears on the screen's next ON_RESUME.
 */
object EnjoyMoment {
    /** How long the result has to stay calm on screen first, so the question never lands during a transition. */
    const val DWELL_MS = 2_000L

    data class Pending(val placement: String, val awaitingReturn: Boolean = false)

    data class Screen(
        /** Lifecycle at least RESUMED. */
        val resumed: Boolean,
        /** The activity window has focus: false under a share sheet, a chooser, a Compose dialog, sheet or menu. */
        val focused: Boolean,
        /** The preview of the app is on screen. */
        val previewVisible: Boolean,
        /** A screen showing the result is on screen (the preview counts too). */
        val resultVisible: Boolean,
        /** Something is running: a build, a change, a publish, a save, an export, a load. */
        val busy: Boolean,
        /** An app dialog or sheet the screen knows about is open (publish name, close prompt, version history...). */
        val dialogOpen: Boolean,
    )

    fun ready(pending: Pending?, screen: Screen): Boolean {
        if (pending == null || pending.awaitingReturn) return false
        if (!screen.resumed || !screen.focused || screen.busy || screen.dialogOpen) return false
        return if (pending.placement == EnjoyPrompt.PLACEMENT_AFTER_BUILD) screen.previewVisible
        else screen.previewVisible || screen.resultVisible
    }

    /** The screen came back to the front (ON_RESUME): a moment waiting for the person to return from another app may now run. */
    fun onResumed(pending: Pending?): Pending? = pending?.copy(awaitingReturn = false)
}
