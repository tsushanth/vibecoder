package com.kreativekoala.vibecoder.ui.apps.play

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.vibecoder.data.model.AabKey
import com.kreativekoala.vibecoder.data.repository.BuildModes
import com.kreativekoala.vibecoder.data.repository.PlayApi
import com.kreativekoala.vibecoder.data.repository.PlayExportRepository
import com.kreativekoala.vibecoder.data.repository.PlayExportResult
import com.kreativekoala.vibecoder.data.repository.PlayInfo
import com.kreativekoala.vibecoder.data.repository.PlayRules
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.OutputStream
import javax.inject.Inject

data class PlayState(
    /** The server offers the Google Play download (modes aabExport). */
    val offered: Boolean = false,
    val open: Boolean = false,
    val info: PlayInfo? = null,
    val infoFailed: Boolean = false,
    val packageName: String = "",
    /** Update (attach your upload key) is picked; else First release. */
    val update: Boolean = false,
    /** The attached key file's name; its bytes stay out of this state. */
    val keyName: String? = null,
    /** Masked field; cleared after every request and when the panel closes. Never logged or saved. */
    val password: String = "",
    val alias: String = PlayRules.DEFAULT_ALIAS,
    val busy: Boolean = false,
    val problem: PlayRules.Problem? = null,
    /** A built zip waits in the temp file for the save dialog: its suggested name. Consumed by the screen ([PlayController.saveAsked]). */
    val askSave: String? = null,
    /** "first" / "update" once the zip was saved: the done note. */
    val doneKind: String? = null
) {
    override fun toString(): String = "PlayState(open=$open, busy=$busy, update=$update, problem=$problem)" // never the password
}

/**
 * State of "Download for Google Play"; plain class so it can be unit-tested without Android. The returned zip (bundle, new upload key,
 * README) is written to one temp file per project and kind ([tempFile]), copied to where the person saves it, then deleted; the
 * temp file is also deleted when the panel closes. The upload key and its password are held only until the request ends.
 */
class PlayController(
    private val api: PlayApi,
    private val scope: CoroutineScope,
    private val tempFile: (projectId: String, kind: String) -> File,
    private val offered: suspend () -> Boolean
) {
    private val _state = MutableStateFlow(PlayState())
    val state: StateFlow<PlayState> = _state
    private var projectId: String? = null
    private var keyBase64: String? = null
    private var readyKind: String? = null

    fun bind(id: String) {
        if (projectId == id) return
        // a save that finished before the first bind (Android closed the app behind the dialog) keeps its note
        val first = projectId == null
        projectId = id
        _state.value = if (first) PlayState(doneKind = _state.value.doneKind, problem = _state.value.problem) else PlayState()
        scope.launch {
            val on = offered()
            if (projectId == id) _state.update { it.copy(offered = on) }
        }
    }

    fun open() {
        val id = projectId ?: return
        _state.update { it.copy(open = true, doneKind = null, problem = null) }
        if (_state.value.info != null) return
        _state.update { it.copy(infoFailed = false) }
        scope.launch {
            val info = api.info(id)
            if (projectId != id) return@launch
            _state.update {
                if (info == null) it.copy(infoFailed = true)
                else it.copy(info = info, packageName = info.packageName, update = info.locked)
            }
        }
    }

    fun close() {
        if (_state.value.busy) return
        forgetKey()
        projectId?.let { deleteTemps(it) }
        readyKind = null
        _state.update { it.copy(open = false, problem = null, askSave = null, password = "", keyName = null) }
    }

    fun setPackage(v: String) = _state.update { it.copy(packageName = v.take(100), problem = null) }
    fun setUpdate(on: Boolean) = _state.update { it.copy(update = on, problem = null) }
    fun setPassword(v: String) = _state.update { it.copy(password = v.take(128)) }
    fun setAlias(v: String) = _state.update { it.copy(alias = v.take(128)) }

    /** A key file read by the screen; [bytes] null = it could not be read. */
    fun keyPicked(name: String?, size: Long?, bytes: ByteArray?) {
        forgetKey()
        _state.update { it.copy(keyName = null, problem = null) }
        PlayRules.keyFileProblem(name, size ?: bytes?.size?.toLong())?.let { p -> _state.update { it.copy(problem = p) }; return }
        if (bytes == null || bytes.isEmpty() || bytes.size > PlayRules.MAX_KEY_BYTES) { _state.update { it.copy(problem = PlayRules.Problem.KEY_SIZE) }; return }
        keyBase64 = encode(bytes)
        _state.update { it.copy(keyName = name) }
    }

    fun keyRefused(problem: PlayRules.Problem) {
        forgetKey()
        _state.update { it.copy(keyName = null, problem = problem) }
    }

    /** Download: checks, then the build (minutes), then asks the screen for the save dialog. A zip already built is offered again. */
    fun submit() {
        val id = projectId ?: return
        val s = _state.value
        val info = s.info ?: return
        if (s.busy) return
        readyKind?.let { k -> if (tempFile(id, k).exists()) { _state.update { it.copy(askSave = savedName ?: DEFAULT_NAME, problem = null) }; return } }
        if (!info.locked) PlayRules.packageProblem(s.packageName.trim(), info.defaultPackage)?.let { p -> _state.update { it.copy(problem = p) }; return }
        var key: AabKey? = null
        if (s.update) {
            val jks = keyBase64 ?: run { _state.update { it.copy(problem = PlayRules.Problem.KEY_MISSING) }; return }
            if (s.password.isEmpty()) { _state.update { it.copy(problem = PlayRules.Problem.PASSWORD_MISSING) }; return }
            key = AabKey(jks = jks, password = s.password, alias = s.alias)
        }
        val body = PlayRules.body(s.packageName, info.locked, key)
        val kind = if (key != null) "update" else "first"
        val out = tempFile(id, kind)
        _state.update { it.copy(busy = true, problem = null, doneKind = null) }
        scope.launch {
            val r = try {
                api.export(id, body, out)
            } finally {
                // the key and its password are used for this one request only
                forgetKey()
                _state.update { it.copy(busy = false, password = "", keyName = null) }
            }
            when (r) {
                is PlayExportResult.Ok -> {
                    readyKind = r.kind
                    savedName = r.fileName
                    if (r.kind != kind) out.renameTo(tempFile(id, r.kind))
                    _state.update {
                        it.copy(
                            askSave = r.fileName,
                            info = if (info.locked) info else info.copy(packageName = s.packageName.trim(), locked = true)
                        )
                    }
                }
                is PlayExportResult.Refused -> _state.update { it.copy(problem = r.problem) }
            }
        }
    }

    private var savedName: String? = null

    /** The save dialog was shown (whatever the person does there). */
    fun saveAsked() = _state.update { it.copy(askSave = null) }

    /**
     * The person picked where to save: the temp zip is copied there and deleted. The project is named here rather than taken from
     * [bind]: when Android closed the app behind the dialog, the answer arrives before the screen binds.
     */
    fun saveTo(id: String, open: suspend () -> OutputStream?) {
        scope.launch {
            val kind = listOf("first", "update").firstOrNull { tempFile(id, it).exists() }
            val ok = kind != null && runCatching {
                val src = tempFile(id, kind)
                (open() ?: error("no stream")).use { out -> src.inputStream().use { it.copyTo(out) } }
            }.isSuccess
            deleteTemps(id)
            readyKind = null
            _state.update { if (ok) it.copy(doneKind = kind, problem = null) else it.copy(problem = PlayRules.Problem.FAILED) }
        }
    }

    /** Leaving the screen: nothing of the download stays behind. */
    fun clear() {
        forgetKey()
        projectId?.let { deleteTemps(it) }
    }

    private fun deleteTemps(id: String) {
        listOf("first", "update").forEach { runCatching { tempFile(id, it).delete() } }
    }

    private fun forgetKey() {
        keyBase64 = null
    }

    companion object {
        const val DEFAULT_NAME = "app-google-play.zip"
        /** Swappable for unit tests (android.util.Base64 is not there). */
        var encode: (ByteArray) -> String = { Base64.encodeToString(it, Base64.NO_WRAP) }
    }
}

@HiltViewModel
class PlayExportViewModel @Inject constructor(
    repo: PlayExportRepository,
    modes: BuildModes,
    @ApplicationContext private val context: Context
) : ViewModel() {
    private val dir = File(context.cacheDir, "play-export")
    val controller = PlayController(repo, viewModelScope, { id, kind -> tempFileFor(dir, id, kind) }) { modes.refresh().aabExport }

    init {
        // a zip left by a run that ended before it was saved (older than the longest build plus the save dialog)
        viewModelScope.launch(Dispatchers.IO) {
            val cutoff = System.currentTimeMillis() - STALE_MS
            dir.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { runCatching { it.delete() } }
        }
    }

    fun pickKey(resolver: ContentResolver, uri: Uri) {
        viewModelScope.launch {
            val (name, size, bytes) = withContext(Dispatchers.IO) { readKey(resolver, uri) }
            controller.keyPicked(name, size, bytes)
        }
    }

    fun saveTo(projectId: String, resolver: ContentResolver, uri: Uri) =
        controller.saveTo(projectId) { withContext(Dispatchers.IO) { resolver.openOutputStream(uri, "w") } }

    override fun onCleared() {
        controller.clear()
    }

    companion object {
        private const val STALE_MS = 30L * 60 * 1000

        fun tempFileFor(dir: File, projectId: String, kind: String): File =
            File(dir, "${projectId.replace(Regex("[^A-Za-z0-9-]"), "_").take(64)}.$kind.zip")

        /** Name, size and bytes (null when unreadable or over the limit, so the rules say why). */
        private fun readKey(resolver: ContentResolver, uri: Uri): Triple<String?, Long?, ByteArray?> {
            var name: String? = null
            var size: Long? = null
            runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !c.isNull(it) }?.let { name = c.getString(it) }
                        c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
                    }
                }
            }
            val n = name ?: uri.lastPathSegment
            if (PlayRules.keyFileProblem(n, size) != null) return Triple(n, size, null)
            val bytes = runCatching {
                resolver.openInputStream(uri)?.use { com.kreativekoala.vibecoder.ui.create.SourceDocReader.capped(it, PlayRules.MAX_KEY_BYTES) }
            }.getOrNull()
            return Triple(n, size, bytes)
        }
    }
}
