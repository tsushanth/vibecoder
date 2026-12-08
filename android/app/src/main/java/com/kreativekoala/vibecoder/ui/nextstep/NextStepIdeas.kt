package com.kreativekoala.vibecoder.ui.nextstep

import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.NextStepItem

/** What a chip shows and what is sent as the change request when it is tapped. */
data class ChipText(val shown: String, val sent: String)

/**
 * The closed list of suggestion ids the server can send, each with a one-sentence string in the app's own resources (all app languages).
 * A known id shows that string and sends the same string, so the builder answers in the person's language. An unknown id shows the
 * server's English `label` and sends its `prompt`. A raw id is never shown.
 */
object NextStepIdeas {
    @StringRes
    fun stringFor(id: String): Int? = IDEAS[id]

    /** [localized] reads a string resource in the person's language. */
    fun resolve(item: NextStepItem, localized: (Int) -> String): ChipText {
        val res = IDEAS[item.id]
        if (res != null) {
            val text = localized(res).trim()
            if (text.isNotEmpty()) return ChipText(text, text)
        }
        return ChipText(item.label, item.prompt)
    }

    val ids: Set<String> get() = IDEAS.keys

    private val IDEAS: Map<String, Int> = mapOf(
        "dark_mode" to R.string.nxt_idea_dark_mode,
        "save_here" to R.string.nxt_idea_save_here,
        "export_csv" to R.string.nxt_idea_export_csv,
        "chart" to R.string.nxt_idea_chart,
        "search" to R.string.nxt_idea_search,
        "edit_delete" to R.string.nxt_idea_edit_delete,
        "categories" to R.string.nxt_idea_categories,
        "stats" to R.string.nxt_idea_stats,
        "goal" to R.string.nxt_idea_goal,
        "sound" to R.string.nxt_idea_sound,
        "best_score" to R.string.nxt_idea_best_score,
        "levels" to R.string.nxt_idea_levels,
        "touch_controls" to R.string.nxt_idea_touch_controls,
        "pause" to R.string.nxt_idea_pause,
        "share" to R.string.nxt_idea_share,
        "mobile" to R.string.nxt_idea_mobile,
        "animations" to R.string.nxt_idea_animations,
        "print" to R.string.nxt_idea_print,
        "undo" to R.string.nxt_idea_undo,
        "settings" to R.string.nxt_idea_settings,
        "contact" to R.string.nxt_idea_contact,
        "faq" to R.string.nxt_idea_faq,
        "colors" to R.string.nxt_idea_colors,
        "reset" to R.string.nxt_idea_reset,
        "quiz_more" to R.string.nxt_idea_quiz_more,
    )
}
