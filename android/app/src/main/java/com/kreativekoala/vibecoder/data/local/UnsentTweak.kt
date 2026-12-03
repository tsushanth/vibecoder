package com.kreativekoala.vibecoder.data.local

import android.content.Context

/**
 * The words of a change that has not been seen to succeed, per project. Kept from the moment it is sent until its result
 * arrives, so they are still there after an error, a closed screen or the system ending the app in the background.
 */
object UnsentTweak {
    private const val PREFS = "unsent_tweaks"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun keep(context: Context, projectId: String, text: String) = prefs(context).edit().putString(projectId, text).apply()

    fun forget(context: Context, projectId: String) = prefs(context).edit().remove(projectId).apply()

    fun of(context: Context, projectId: String): String? = prefs(context).getString(projectId, null)?.takeIf { it.isNotBlank() }
}
