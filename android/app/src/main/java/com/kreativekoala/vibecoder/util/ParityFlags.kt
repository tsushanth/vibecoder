package com.kreativekoala.vibecoder.util

/**
 * Switches for the Replit/Lovable parity features (2026-12-21). Each one is turned on only after it passed a test on a real phone;
 * the server keeps its own switch for every route these use, so a feature on here and off on the server simply does not show.
 */
object ParityFlags {
    // All on from 2.8.0 (100), after the release-config phone test (2026-12-22). Set one to false to hide that feature again.

    /** "Code" card on the project page: read the current files, save them as a ZIP (server: CODE_VIEW_ENABLED). */
    val CODE_VIEW = true

    /** Plan first: change the outline before Build, skip the plan while it is written, and a plan for a long change (server:
     *  PLAN_TO_BUILDER_ENABLED for the outline, CHANGE_PLAN_ENABLED for changes). */
    val PLAN_EDIT = true

    /** Visual edit in the preview: Select, tap an element, change its text or colour or describe a change for it. */
    val VISUAL_EDIT = true

    /** "Instructions for every change" on the project page (server: PROJECT_KNOWLEDGE_ENABLED, on unless "false"). */
    val KNOWLEDGE = true

    /** Checkpoints: Preview on each older version in Version history, with one-tap Restore (server: VERSION_PREVIEW_ENABLED). */
    val VERSION_PREVIEW = true

    /** A picture with a change: attach a screenshot or example in the preview's change box (server: TWEAK_IMAGE_ENABLED). */
    val TWEAK_PICTURE = true
}
