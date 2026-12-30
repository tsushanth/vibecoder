package com.kreativekoala.vibecoder.data.repository

import android.content.Context
import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.data.model.ModesResponse
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

/** Which build modes the server offers. All off (the Create screen and visual edit as before) unless the server says true. */
data class Modes(
    val slides: Boolean = false,
    val sourceDoc: Boolean = false,
    val quickEdit: Boolean = false,
    /** "Dashboard" in the new-app picker, and a dashboard's Open dashboard / Replace data. */
    val dataDash: Boolean = false,
    /** "Download for Google Play" next to the APK download. */
    val aabExport: Boolean = false
) {
    companion object {
        val OFF = Modes()

        /** Only an explicit true switches a mode on: a missing body or field, a 404 or any error is off. */
        fun parse(r: ModesResponse?): Modes = Modes(
            slides = r?.slides == true, sourceDoc = r?.sourceDoc == true, quickEdit = r?.quickEdit == true,
            dataDash = r?.dataDash == true, aabExport = r?.aabExport == true
        )

        /** Debug builds with the force file: every mode on. */
        val ALL = Modes(slides = true, sourceDoc = true, quickEdit = true, dataDash = true, aabExport = true)
    }
}

/** GET api/projects/modes, asked each time the Create screen shows (cheap and public); the last answer is kept for this run. */
@Singleton
class BuildModes @Inject constructor(
    private val api: VibeBuildApi,
    @ApplicationContext private val context: Context
) {
    private val _state = MutableStateFlow(Modes.OFF)
    val state: StateFlow<Modes> = _state.asStateFlow()

    suspend fun refresh(): Modes {
        val modes = if (debugForced()) Modes.ALL else fetch(api::getModes)
        _state.value = modes
        return modes
    }

    /** Debug builds only: `adb shell run-as <package> touch files/force_modes` shows every mode (slides, documents, quick edit, dashboards, Google Play download) before the server offers them. */
    private suspend fun debugForced(): Boolean =
        BuildConfig.DEBUG && withContext(Dispatchers.IO) { File(context.filesDir, FORCE_FILE).exists() }

    companion object {
        const val FORCE_FILE = "force_modes"

        /** One read of the modes; any failure (404 before the server has the route, no network, a bad body) is both off. */
        suspend fun fetch(get: suspend () -> ModesResponse?): Modes = try {
            Modes.parse(get())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Modes.OFF
        }
    }
}
