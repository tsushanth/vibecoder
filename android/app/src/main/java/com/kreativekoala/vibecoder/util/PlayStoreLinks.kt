package com.kreativekoala.vibecoder.util

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri

/** Opens this app's Play listing (for the Settings "Rate VibeBuild" row). Independent of the in-app review flow. */
object PlayStoreLinks {
    fun marketUrl(packageName: String) = "market://details?id=$packageName"
    fun webUrl(packageName: String) = "https://play.google.com/store/apps/details?id=$packageName"

    const val PLAY_STORE = "com.android.vending"

    /** (url, target package or null) in the order they are tried: Play Store app, any market:// handler, then the web listing. */
    fun attempts(packageName: String): List<Pair<String, String?>> =
        listOf(marketUrl(packageName) to PLAY_STORE, marketUrl(packageName) to null, webUrl(packageName) to null)

    /**
     * Opens the Play listing. The market:// link goes to the Play Store app directly: without a target, phones with a second store
     * (Samsung's Galaxy Store) show an "Open with" chooser, and a rating can only be left in Play. Falls back to any market://
     * handler, then the web listing. Returns false, after showing a message, if nothing could be opened.
     */
    fun openListing(context: Context): Boolean {
        for ((url, target) in attempts(context.packageName)) {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (target != null) intent.setPackage(target)
            try {
                context.startActivity(intent)
                return true
            } catch (_: ActivityNotFoundException) {
                // no handler (Play Store missing or disabled): try the next one
            }
        }
        // nothing could open it: say so (a tap must never do nothing, 2026-12-29)
        TapFeedback.show(context, com.kreativekoala.vibecoder.R.string.tap_no_play_store)
        TapFeedback.report(TapFeedback.FLOW_NO_APP, "play_listing")
        return false
    }
}
