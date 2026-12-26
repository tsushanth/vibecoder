package com.kreativekoala.vibecoder.util

import android.content.Context
import com.kreativekoala.vibecoder.R

/**
 * The in-app "app finished building" notice uses the same owner-approved wording as the server push
 * (backend/lib/readyPush.js, approved 2026-12-25): title "Your app is ready" (no "!"), body
 * "\"{app name}\" finished building. Tap to open it.", and no body when there is no name at all.
 */
object ReadyNotice {
    const val MAX_NAME = 40

    /** Same rule as readyAppName on the server: the app's title, else the start of the prompt, shortened to [MAX_NAME]. */
    fun appName(title: String?, prompt: String?): String {
        val raw = title?.trim()?.takeIf { it.isNotEmpty() } ?: prompt?.trim()?.takeIf { it.isNotEmpty() } ?: ""
        val one = raw.replace(Regex("\\s+"), " ")
        return if (one.length > MAX_NAME) one.substring(0, MAX_NAME - 1).trimEnd() + "\u2026" else one
    }

    fun title(c: Context): String = c.appString(R.string.build_chat_ready_title)

    fun body(c: Context, name: String): String = if (name.isEmpty()) "" else c.appString(R.string.notif_ready_body, name)
}
