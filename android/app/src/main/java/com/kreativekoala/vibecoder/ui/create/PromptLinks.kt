package com.kreativekoala.vibecoder.ui.create

/** Links in an app description: the Create screen refuses them, and can take them out for the person. */
object PromptLinks {
    val URL = Regex("https?://\\S+", RegexOption.IGNORE_CASE)

    fun contains(text: String): Boolean = URL.containsMatchIn(text)

    /** The text without its links, with the gaps they leave closed up. Line breaks stay. */
    fun strip(text: String): String =
        text.replace(URL, "")
            .lines()
            .joinToString("\n") { it.replace(Regex("[ \\t]+"), " ").trim() }
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()
}
