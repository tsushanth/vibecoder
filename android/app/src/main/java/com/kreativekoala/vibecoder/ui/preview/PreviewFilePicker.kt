package com.kreativekoala.vibecoder.ui.preview

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Message
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/**
 * File inputs in a previewed app open the system file picker. The app may be somebody else's code, so all it can get is what
 * the person picks there:
 * - the web view asks for a chooser only after a tap;
 * - the picker opens, and its answer is handed over, only while the page shown is the previewed app's own ([isOwnPage]);
 * - only content: addresses of other apps' providers are handed over ([mayHandToPage]);
 * - the view itself stays without file and content access.
 * Camera, microphone and location are not offered; an input that asks for a capture gets the same file picker.
 * It also passes on the errors the previewed app throws ([onError], [PreviewErrors]).
 */
class FilePickerChromeClient(
    /** Where the previewed app lives. */
    private val homeUrl: String,
    private val ownPackage: String,
    /** The package that serves a content authority, or null. */
    private val providerPackage: (String) -> String?,
    private val typeOfExtension: (String) -> String?,
) : WebChromeClient() {
    /** Starts the picker; set by the screen. */
    var launch: ((Intent) -> Unit)? = null

    /** Told what the app threw; set by a screen that offers to fix it. */
    var onError: ((String) -> Unit)? = null

    /** Where window.open and target=_blank go (LinkRouting.kt); set by the view. Without one, no new window opens. */
    var router: LinkRouter? = null

    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean =
        router?.onCreateWindow(view, isUserGesture, resultMsg) ?: false

    /** Visual edit: an element the person tapped while Select was on (VisualEdit.kt). */
    var onPick: ((PickedElement) -> Unit)? = null

    /** The address the view shows now; set by the view. A line logged by the injected Select script has no source of its own. */
    var pageUrl: (() -> String?)? = null

    override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
        onPick?.let { pick ->
            if (isPickFromOwnPage(homeUrl, consoleMessage.sourceId(), pageUrl?.invoke())) VisualEdit.parse(consoleMessage.message())?.let { pick(it); return true }
        }
        val tell = onError ?: return false
        PreviewErrors.fromConsole(
            consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR, consoleMessage.message(), consoleMessage.sourceId(), homeUrl
        )?.let(tell)
        return false // the line is still logged as before
    }

    private class Waiting(val view: WebView, val callback: ValueCallback<Array<Uri>>, val multiple: Boolean)

    private var waiting: Waiting? = null

    override fun onShowFileChooser(webView: WebView, filePathCallback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        answer(null) // an earlier input still waiting
        val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
        val opens = multiple || params.mode == FileChooserParams.MODE_OPEN // nothing that saves or hands over a folder
        val start = launch
        if (!opens || start == null || !isOwnPage(homeUrl, webView.url)) {
            filePathCallback.onReceiveValue(null)
            return true
        }
        waiting = Waiting(webView, filePathCallback, multiple)
        try {
            start(pickerIntent(pickerTypes(params.acceptTypes, typeOfExtension), multiple))
        } catch (e: Exception) {
            Log.w("Preview", "no file picker: ${e.javaClass.simpleName}")
            answer(null)
        }
        return true
    }

    /** The picker closed. */
    fun picked(resultCode: Int, data: Intent?) {
        val asked = waiting ?: return
        val stillHome = isOwnPage(homeUrl, asked.view.url)
        answer(if (resultCode == Activity.RESULT_OK && stillHome) allowed(data, asked.multiple) else null)
    }

    /** The preview is going away: a page must not be left waiting for an answer. */
    fun abandon() = answer(null)

    private fun answer(uris: Array<Uri>?) {
        val asked = waiting ?: return
        waiting = null
        asked.callback.onReceiveValue(uris)
    }

    private fun allowed(data: Intent?, multiple: Boolean): Array<Uri>? {
        val clip = data?.clipData
        val offered = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data?.data)
        val allowed = offered.filter { mayHandToPage(it.scheme, it.authority, ownPackage, providerPackage) }
        return (if (multiple) allowed else allowed.take(1)).takeIf { it.isNotEmpty() }?.toTypedArray()
    }
}

private val HTTPS_HOST = Regex("""^https://([^/?#\\]+)""", RegexOption.IGNORE_CASE)

private fun httpsHost(url: String?): String? = url?.let { HTTPS_HOST.find(it) }?.groupValues?.get(1)?.lowercase()?.removeSuffix(":443")

/** Whether [pageUrl], the page a view shows, is on the same https host and port as [homeUrl], where the previewed app lives. */
fun isOwnPage(homeUrl: String, pageUrl: String?): Boolean {
    val home = httpsHost(homeUrl) ?: return false
    return home == httpsHost(pageUrl)
}

/**
 * Whether a visual-edit console line came from the previewed app. The Select script is run with evaluateJavascript, so the lines it logs
 * have an empty source: those count only while the view itself is on the app's page. A line from any other page or frame names its own
 * address and must be on the app's host.
 */
fun isPickFromOwnPage(homeUrl: String, sourceId: String?, pageUrl: String?): Boolean =
    if (sourceId.isNullOrBlank()) isOwnPage(homeUrl, pageUrl) else isOwnPage(homeUrl, sourceId)

/**
 * Whether a picked address may go to a page. A picker is another app, and what it hands back is read with this app's rights:
 * a file: address, or one served by this app's own providers, could name a private file. Only other apps' content: passes.
 */
fun mayHandToPage(scheme: String?, authority: String?, ownPackage: String, providerPackage: (String) -> String?): Boolean {
    if (scheme != "content") return false
    val provider = authority.orEmpty().substringAfterLast('@') // "0@authority" names the same provider
    if (provider.isEmpty() || provider == ownPackage || provider.startsWith("$ownPackage.")) return false
    return providerPackage(provider) != ownPackage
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

private fun pickerIntent(types: List<String>, multiple: Boolean) = Intent(Intent.ACTION_GET_CONTENT).apply {
    addCategory(Intent.CATEGORY_OPENABLE)
    type = types.singleOrNull() ?: "*/*"
    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
    if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
}

/** The chrome client for one preview of the app at [homeUrl]. */
@Composable
fun rememberFilePickerChromeClient(homeUrl: String): FilePickerChromeClient {
    val context = LocalContext.current
    val client = remember(homeUrl) {
        FilePickerChromeClient(
            homeUrl = homeUrl,
            ownPackage = context.packageName,
            providerPackage = { context.packageManager.resolveContentProvider(it, 0)?.packageName },
            typeOfExtension = { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) },
        )
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { client.picked(it.resultCode, it.data) }
    client.launch = { picker.launch(it) }
    DisposableEffect(client) { onDispose { client.abandon() } }
    return client
}
