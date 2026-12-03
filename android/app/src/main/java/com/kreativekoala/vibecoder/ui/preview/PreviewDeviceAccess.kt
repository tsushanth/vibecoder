package com.kreativekoala.vibecoder.ui.preview

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.MediaStore
import android.util.Log
import android.webkit.GeolocationPermissions
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.net.URI

/**
 * What a generated app shown in a preview can use on the phone.
 *
 * File inputs open the system picker in every preview: the person chooses what to hand over. Camera, microphone and location
 * are offered only in the creator's own preview, only to the previewed app's own pages, and the system permission is asked
 * for the first time such a page asks for it.
 */

/** Where the previewed app's own pages live: the unpacked bundle, or its https site. */
class PreviewHome private constructor(private val bundleDir: File?, private val site: URI?) {
    companion object {
        fun bundle(dir: File) = PreviewHome(dir, null)
        fun site(url: String) = PreviewHome(null, parse(url)?.takeIf { it.scheme == "https" && it.host != null })

        private fun parse(url: String?): URI? = try { url?.let { URI(it) } } catch (_: Exception) { null }
    }

    /** Whether the page being shown, and the origin asking, are both the previewed app itself. */
    fun isHome(pageUrl: String?, askingOrigin: String?): Boolean {
        if (pageUrl == null || askingOrigin == null) return false
        if (bundleDir != null) {
            if (!askingOrigin.startsWith("file:")) return false
            val page = parse(pageUrl)?.takeIf { it.scheme == "file" }?.path ?: return false
            return File(page).canonicalPath.startsWith(bundleDir.canonicalPath + File.separator)
        }
        val home = site ?: return false
        val page = parse(pageUrl) ?: return false
        val asking = parse(askingOrigin) ?: return false
        val folder = home.path.orEmpty().substringBeforeLast('/', "") + "/"
        return sameOrigin(home, page) && sameOrigin(home, asking) && page.path.orEmpty().ifEmpty { "/" }.startsWith(folder)
    }

    private fun sameOrigin(a: URI, b: URI) = b.scheme == a.scheme && a.host.equals(b.host, ignoreCase = true) && a.port == b.port
}

/** The MIME types for a file input's accept list; anything that cannot be expressed as one opens the picker to everything. */
fun pickerTypes(accept: Array<String>?, typeOfExtension: (String) -> String?): List<String> {
    val wanted = accept.orEmpty().flatMap { it.split(',') }.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
    val types = wanted.map { w ->
        when {
            w.startsWith(".") -> typeOfExtension(w.drop(1))
            w.contains('/') -> w
            else -> null
        }
    }
    return if (types.isEmpty() || types.any { it == null }) listOf("*/*") else types.filterNotNull().distinct()
}

/** The system shows one permission dialog at a time: later requests wait their turn instead of being refused. */
class PermissionQueue(private val granted: (String) -> Boolean, private val launch: (List<String>) -> Unit) {
    private val waiting = ArrayDeque<Pair<List<String>, () -> Unit>>()

    fun ask(permissions: List<String>, answered: () -> Unit) {
        waiting.addLast(permissions to answered)
        if (waiting.size == 1) next()
    }

    /** The open dialog was answered. */
    fun answered() {
        waiting.removeFirstOrNull()?.second?.invoke()
        next()
    }

    private fun next() {
        while (true) {
            val (permissions, answered) = waiting.firstOrNull() ?: return
            val missing = permissions.filterNot(granted)
            if (missing.isNotEmpty()) return launch(missing)
            waiting.removeFirst()
            answered()
        }
    }
}

/** What the chrome client needs from the screen it is on. */
interface PreviewDevice {
    fun has(permission: String): Boolean
    fun ask(permissions: List<String>, answered: () -> Unit)
    /** Starts [intent] for a result; false when nothing on the phone can handle it. */
    fun open(intent: Intent, result: (Int, Intent?) -> Unit): Boolean
    fun newPhoto(): Pair<File, Uri>
}

class PreviewChromeClient(private val home: PreviewHome, private val deviceAccess: Boolean, private val device: PreviewDevice) : WebChromeClient() {
    var webView: WebView? = null
    private var pendingFile: ValueCallback<Array<Uri>>? = null
    private val cancelled = mutableSetOf<PermissionRequest>()

    private fun mayUse(origin: String?) = deviceAccess && home.isHome(webView?.url, origin)

    override fun onPermissionRequest(request: PermissionRequest) {
        val origin = request.origin?.toString()
        val wanted = request.resources.mapNotNull { r ->
            when (r) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> r to Manifest.permission.CAMERA
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> r to Manifest.permission.RECORD_AUDIO
                else -> null
            }
        }
        if (wanted.isEmpty() || !mayUse(origin)) return request.deny()
        device.ask(wanted.map { it.second }) {
            if (cancelled.remove(request)) return@ask
            val allowed = wanted.filter { device.has(it.second) }.map { it.first }
            if (allowed.isEmpty() || !mayUse(origin)) request.deny() else request.grant(allowed.toTypedArray())
        }
    }

    override fun onPermissionRequestCanceled(request: PermissionRequest) {
        cancelled.add(request)
    }

    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
        if (!mayUse(origin)) return callback.invoke(origin, false, false)
        fun located() = device.has(Manifest.permission.ACCESS_FINE_LOCATION) || device.has(Manifest.permission.ACCESS_COARSE_LOCATION)
        // a person who allowed only the approximate location is not asked for the precise one again
        val needed = if (located()) emptyList() else listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        device.ask(needed) { callback.invoke(origin, located() && mayUse(origin), false) }
    }

    override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        answerFile(null) // an earlier input still waiting
        pendingFile = callback
        val types = pickerTypes(params.acceptTypes) { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
        val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
        if (params.isCaptureEnabled && types.any { it.startsWith("image/") } && deviceAccess && home.isHome(view.url, view.url)) {
            device.ask(listOf(Manifest.permission.CAMERA)) {
                if (pendingFile !== callback) return@ask
                if (!device.has(Manifest.permission.CAMERA) || !takePhoto()) pick(types, multiple)
            }
        } else {
            pick(types, multiple)
        }
        return true
    }

    /** The preview is going away: a page must not be left waiting for an answer. */
    fun abandon() = answerFile(null)

    private fun answerFile(uris: Array<Uri>?) {
        pendingFile?.onReceiveValue(uris)
        pendingFile = null
    }

    private fun takePhoto(): Boolean = try {
        val (file, uri) = device.newPhoto()
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri("", uri)
        device.open(intent) { code, _ -> answerFile(if (code == Activity.RESULT_OK && file.length() > 0) arrayOf(uri) else null) }
    } catch (e: Exception) {
        Log.w("Preview", "camera not available: ${e.javaClass.simpleName}")
        false
    }

    private fun pick(types: List<String>, multiple: Boolean) {
        val intent = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.singleOrNull() ?: "*/*")
        if (types.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        val opened = device.open(intent) { code, data -> answerFile(if (code == Activity.RESULT_OK) pickedUris(data) else null) }
        if (!opened) answerFile(null)
    }

    // content: only. A file: address handed back by another app could name one of this app's private files.
    private fun pickedUris(data: Intent?): Array<Uri>? {
        val clip = data?.clipData
        val uris = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data?.data)
        return uris.filter { it.scheme == "content" }.toTypedArray().takeIf { it.isNotEmpty() }
    }
}

private class ScreenDevice(private val context: Context) : PreviewDevice {
    lateinit var launchPermissions: (List<String>) -> Unit
    lateinit var launchActivity: (Intent) -> Unit
    private var result: ((Int, Intent?) -> Unit)? = null
    val queue = PermissionQueue(::has) { launchPermissions(it) }

    override fun has(permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    override fun ask(permissions: List<String>, answered: () -> Unit) = queue.ask(permissions, answered)

    override fun open(intent: Intent, result: (Int, Intent?) -> Unit): Boolean = try {
        this.result = result
        launchActivity(intent)
        true
    } catch (e: Exception) {
        this.result = null
        Log.w("Preview", "nothing can handle ${intent.action}: ${e.javaClass.simpleName}")
        false
    }

    fun activityAnswered(code: Int, data: Intent?) {
        val waiting = result
        result = null
        waiting?.invoke(code, data)
    }

    override fun newPhoto(): Pair<File, Uri> {
        val dir = File(context.cacheDir, "preview-captures").apply { mkdirs() }
        dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 24 * 60 * 60 * 1000L }?.forEach { it.delete() }
        val file = File.createTempFile("photo-", ".jpg", dir)
        return file to FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    }
}

/** The chrome client for one preview; [deviceAccess] is true only in the creator's own preview. */
@Composable
fun rememberPreviewChromeClient(home: PreviewHome, key: String, deviceAccess: Boolean): PreviewChromeClient {
    val context = LocalContext.current
    val device = remember { ScreenDevice(context) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { device.queue.answered() }
    val activity = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { device.activityAnswered(it.resultCode, it.data) }
    device.launchPermissions = { permissions.launch(it.toTypedArray()) }
    device.launchActivity = { activity.launch(it) }
    val client = remember(key, deviceAccess) { PreviewChromeClient(home, deviceAccess, device) }
    DisposableEffect(client) { onDispose { client.abandon() } }
    return client
}
