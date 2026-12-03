package com.vibebuild.export

import android.Manifest
import android.app.Activity
import android.content.ClipData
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
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File

/**
 * File inputs, camera, microphone and location for the exported app's own pages.
 *
 * The manifest declares a device permission only for an app whose code uses it (the build adds it), and the system asks the
 * person the first time the page asks. A capability the manifest does not declare is refused. Pages from elsewhere that end
 * up in the WebView get nothing. Must be created in onCreate (it registers for activity results).
 */
class DeviceAccess(private val activity: AppCompatActivity, private val webView: WebView, private val home: String) : WebChromeClient() {
    private var pendingFile: ValueCallback<Array<Uri>>? = null
    private var activityAnswer: ((Int, Intent?) -> Unit)? = null
    private val waiting = ArrayDeque<Pair<List<String>, () -> Unit>>()
    private val cancelled = mutableSetOf<PermissionRequest>()

    private val permissionLauncher = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        waiting.removeFirstOrNull()?.second?.invoke()
        askNext()
    }
    private val activityLauncher = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val answer = activityAnswer
        activityAnswer = null
        answer?.invoke(it.resultCode, it.data)
    }

    private val declared: Set<String> by lazy {
        @Suppress("DEPRECATION")
        activity.packageManager.getPackageInfo(activity.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions?.toSet().orEmpty()
    }

    private fun has(permission: String) = ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED

    // The system shows one permission dialog at a time: later requests wait their turn.
    private fun ask(permissions: List<String>, answered: () -> Unit) {
        waiting.addLast(permissions.filter { it in declared } to answered)
        if (waiting.size == 1) askNext()
    }

    private fun askNext() {
        while (true) {
            val (permissions, answered) = waiting.firstOrNull() ?: return
            val missing = permissions.filterNot(::has)
            if (missing.isNotEmpty()) return permissionLauncher.launch(missing.toTypedArray())
            waiting.removeFirst()
            answered()
        }
    }

    /** The app's own pages: its https host, or the bundled files when it runs without one. */
    private fun isHome(origin: String?): Boolean {
        val page = webView.url ?: return false
        if (origin == null) return false
        return if (home.startsWith("file:")) page.startsWith(home) && origin.startsWith("file:")
        else page.startsWith("$home/") && (origin == home || origin == "$home/")
    }

    override fun onPermissionRequest(request: PermissionRequest) {
        val origin = request.origin?.toString()
        val wanted = request.resources.mapNotNull { r ->
            when (r) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> r to Manifest.permission.CAMERA
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> r to Manifest.permission.RECORD_AUDIO
                else -> null
            }
        }.filter { it.second in declared }
        if (wanted.isEmpty() || !isHome(origin)) return request.deny()
        ask(wanted.map { it.second }) {
            if (cancelled.remove(request)) return@ask
            val allowed = wanted.filter { has(it.second) }.map { it.first }
            if (allowed.isEmpty() || !isHome(origin)) request.deny() else request.grant(allowed.toTypedArray())
        }
    }

    override fun onPermissionRequestCanceled(request: PermissionRequest) {
        cancelled.add(request)
    }

    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
        if (!isHome(origin)) return callback.invoke(origin, false, false)
        fun located() = has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION)
        val needed = if (located()) emptyList() else listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        ask(needed) { callback.invoke(origin, located() && isHome(origin), false) }
    }

    override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        answerFile(null) // an earlier input still waiting
        pendingFile = callback
        val types = pickerTypes(params.acceptTypes)
        val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
        val url = view.url
        if (params.isCaptureEnabled && types.any { it.startsWith("image/") } && url != null && url.startsWith(home)) {
            // The camera app needs no permission of ours unless the manifest declares the camera; then it must be granted first.
            ask(listOf(Manifest.permission.CAMERA)) {
                if (pendingFile !== callback) return@ask
                val allowed = Manifest.permission.CAMERA !in declared || has(Manifest.permission.CAMERA)
                if (!allowed || !takePhoto()) pick(types, multiple)
            }
        } else {
            pick(types, multiple)
        }
        return true
    }

    private fun pickerTypes(accept: Array<String>?): List<String> {
        val wanted = accept.orEmpty().flatMap { it.split(',') }.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        val types = wanted.map { w ->
            when {
                w.startsWith(".") -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(w.drop(1))
                w.contains('/') -> w
                else -> null
            }
        }
        return if (types.isEmpty() || types.any { it == null }) listOf("*/*") else types.filterNotNull().distinct()
    }

    private fun answerFile(uris: Array<Uri>?) {
        pendingFile?.onReceiveValue(uris)
        pendingFile = null
    }

    private fun open(intent: Intent, answer: (Int, Intent?) -> Unit): Boolean = try {
        activityAnswer = answer
        activityLauncher.launch(intent)
        true
    } catch (e: Exception) {
        activityAnswer = null
        Log.w("DeviceAccess", "nothing can handle ${intent.action}: ${e.javaClass.simpleName}")
        false
    }

    private fun takePhoto(): Boolean = try {
        val dir = File(activity.cacheDir, "captures").apply { mkdirs() }
        dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 24 * 60 * 60 * 1000L }?.forEach { it.delete() }
        val file = File.createTempFile("photo-", ".jpg", dir)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.captures", file)
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri("", uri)
        open(intent) { code, _ -> answerFile(if (code == Activity.RESULT_OK && file.length() > 0) arrayOf(uri) else null) }
    } catch (e: Exception) {
        Log.w("DeviceAccess", "camera not available: ${e.javaClass.simpleName}")
        false
    }

    private fun pick(types: List<String>, multiple: Boolean) {
        val intent = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.singleOrNull() ?: "*/*")
        if (types.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        val opened = open(intent) { code, data ->
            val clip = data?.clipData
            val uris = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data?.data)
            // content: only. A file: address handed back by another app could name one of this app's private files.
            answerFile(if (code == Activity.RESULT_OK) uris.filter { it.scheme == "content" }.toTypedArray().takeIf { it.isNotEmpty() } else null)
        }
        if (!opened) answerFile(null)
    }
}
