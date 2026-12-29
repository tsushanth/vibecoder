package com.kreativekoala.vibecoder.data.repository

import androidx.annotation.StringRes
import com.kreativekoala.vibecoder.R

/**
 * The slides errors the server sends as English text (worker/server.js, routes/slides.routes.js), shown in the app's language.
 * Any other text is left as it is.
 */
object SlidesText {
    const val OUTPUT_SLIDES = "slides"

    private val known = mapOf(
        "The slides could not be made. Please try again." to R.string.slides_err_build,
        "Could not apply the change to the slides. Please try again." to R.string.slides_err_change,
        "The PDF could not be made right now. Please try again." to R.string.slides_err_pdf,
        "This project is not a slide deck" to R.string.slides_err_not_deck
    )

    @StringRes
    fun resFor(serverMessage: String?): Int? = serverMessage?.trim()?.let { known[it] }
}
