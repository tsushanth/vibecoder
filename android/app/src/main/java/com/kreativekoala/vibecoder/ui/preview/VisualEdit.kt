package com.kreativekoala.vibecoder.ui.preview

import org.json.JSONObject

/** An element tapped in the preview (visual edit). Everything in it is the app's own text: shown as text only. */
data class PickedElement(val tag: String, val text: String, val path: String, val html: String, val color: String, val bg: String,
    /** Its computed font size ("16px"), for quick edit's size control; empty when the page did not say. */
    val size: String = "")

/**
 * Visual edit (Lovable Visual Edits, 2026-12-21) in the app's preview. [SCRIPT] is run in the page when the person taps Select; the next
 * tap on the page picks that element instead of pressing it and logs it to the console with [PREFIX] (read by the chrome client).
 * Every edit is an ordinary change whose words name the element: the same wording as the web app (web/src/lib/visualEdit.ts).
 */
object VisualEdit {
    const val PREFIX = "__vbpick__"
    /** The change's `via`, so the server counts visual edits apart from typed changes. */
    const val VIA = "visual_edit"
    private const val MAX_CHANGE = 2000

    // ES5, idempotent: defines window.__vbPick(on) once per page. The highlight is a fixed box that never takes taps.
    val SCRIPT = """
(function(){if(window.__vbPick)return;var picking=false,box=null;
function where(n){var p=[];while(n&&n.nodeType===1&&p.length<5&&n.tagName!=='HTML'&&n.tagName!=='BODY'){var s=n.tagName.toLowerCase();if(n.id){p.unshift(s+'#'+n.id);break}var c=String(n.getAttribute('class')||'').trim().split(/\s+/).filter(Boolean).slice(0,2);p.unshift(c.length?s+'.'+c.join('.'):s);n=n.parentElement}return p.join(' > ').slice(0,200)}
function mark(el){if(!el||!el.getBoundingClientRect)return;if(!box){box=document.createElement('div');box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7c3aed;background:rgba(124,58,237,.12);border-radius:4px';document.documentElement.appendChild(box)}var r=el.getBoundingClientRect();box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';box.style.display='block'}
document.addEventListener('click',function(e){if(!picking)return;var el=e.target;if(!el||el.nodeType!==1)return;e.preventDefault();e.stopPropagation();picking=false;mark(el);var cs=getComputedStyle(el);console.log('$PREFIX'+JSON.stringify({tag:String(el.tagName||'').toLowerCase().slice(0,20),text:String(el.innerText||el.value||el.getAttribute('alt')||el.getAttribute('aria-label')||'').replace(/\s+/g,' ').trim().slice(0,200),path:where(el),html:String(el.outerHTML||'').slice(0,500),color:String(cs.color||'').slice(0,40),bg:String(cs.backgroundColor||'').slice(0,40),size:String(cs.fontSize||'').slice(0,20)}))},true);
window.__vbPick=function(on){picking=!!on;if(!on&&box)box.style.display='none'};})();
""".trimIndent()

    fun start(): String = "$SCRIPT\nwindow.__vbPick(true);"
    fun stop(): String = "window.__vbPick&&window.__vbPick(false);"

    private val UNPRINTABLE = Regex("[\\p{Cc}\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+")
    private fun flat(v: String?, max: Int) = (v ?: "").take(max * 2).replace(UNPRINTABLE, " ").trim().take(max)

    /** The picked element from a console line, or null for anything else. */
    fun parse(message: String?): PickedElement? {
        if (message == null || !message.startsWith(PREFIX)) return null
        val o = runCatching { JSONObject(message.removePrefix(PREFIX).take(4000)) }.getOrNull() ?: return null
        val tag = flat(o.optString("tag"), 20).lowercase()
        if (!Regex("^[a-z][a-z0-9-]*$").matches(tag)) return null
        return PickedElement(tag, flat(o.optString("text"), 200), flat(o.optString("path"), 200), flat(o.optString("html"), 500),
            flat(o.optString("color"), 40), flat(o.optString("bg"), 40), flat(o.optString("size"), 20))
    }

    fun label(el: PickedElement): String {
        val words = if (el.text.length > 40) el.text.take(40) + "…" else el.text
        return if (words.isEmpty()) "<${el.tag}>" else "<${el.tag}> “$words”"
    }

    /** The change words scoped to the element; its details are shortened to fit the server's limit. */
    fun scopedChange(words: String, el: PickedElement): String {
        val base = words.trim().take(MAX_CHANGE)
        val head = "$base\n\nChange only this one element of the page and leave everything else as it is.\n"
        val room = MAX_CHANGE - head.length
        if (room < 30) return base
        val parts = listOfNotNull("Element: <${el.tag}>", el.path.takeIf { it.isNotEmpty() }?.let { "Where: $it" },
            el.text.takeIf { it.isNotEmpty() }?.let { "Its text: \"$it\"" }, el.html.takeIf { it.isNotEmpty() }?.let { "Its HTML: $it" })
        var out = ""
        for (p in parts) {
            val next = if (out.isEmpty()) p else "$out\n$p"
            if (next.length > room) break
            out = next
        }
        return head + out
    }

    fun textChange(el: PickedElement, newText: String): String =
        scopedChange("Change the text of this element from \"${el.text}\" to \"${newText.replace(Regex("\\s+"), " ").trim().take(300)}\". Keep its style.", el)

    fun colourChange(el: PickedElement, background: Boolean, hex: String): String {
        val h = if (Regex("^#[0-9a-fA-F]{6}$").matches(hex)) hex.lowercase() else "#000000"
        return scopedChange(if (background) "Make the background colour of this element $h." else "Make the text colour of this element $h.", el)
    }

    /** Colours offered for a quick change (no free colour picker on the phone). */
    val SWATCHES = listOf("#111111", "#ffffff", "#7c3aed", "#2563eb", "#16a34a", "#dc2626", "#f59e0b", "#ec4899")
}
