package com.kreativekoala.vibecoder.util

/**
 * Switches for the Replit/Lovable parity features (2026-12-21). Each one is turned on only after it passed a test on a real phone;
 * the server keeps its own switch for every route these use, so a feature on here and off on the server simply does not show.
 */
object ParityFlags {
    /** "Code" card on the project page: read the current files, save them as a ZIP (server: CODE_VIEW_ENABLED). */
    const val CODE_VIEW = false
}
