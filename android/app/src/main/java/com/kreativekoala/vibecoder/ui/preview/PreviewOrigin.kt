package com.kreativekoala.vibecoder.ui.preview

/** The made-up https host a project's local files are shown on. `.invalid` can never be a real site. */
object PreviewOrigin {
    /** The person's own previews share one, so an app keeps what it saved from one preview to the next. */
    const val OWN = "own"
    private const val SUFFIX = ".preview.vibebuild.invalid"

    fun host(origin: String): String {
        val label = origin.lowercase().filter { it in 'a'..'z' || it in '0'..'9' || it == '-' }.take(60).trim('-')
        return (label.ifEmpty { OWN }) + SUFFIX
    }
}
