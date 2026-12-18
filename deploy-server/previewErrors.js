// Errors a generated app throws while its maker looks at it in the builder's preview frame.
//
// The page is only touched when it is asked for with ?vbpreview=1 (the builder adds that to the frame address), so what
// visitors get is unchanged. The script does nothing outside a frame, keeps what it sees until the frame's parent says
// hello, and answers only a parent whose origin is on the list. It sends the error text and the label of the last control
// pressed; nothing is sent over the network and nothing is stored.
//
// web/src/lib/previewErrors.ts carries the same script for the inline preview (a test keeps the two identical).

export const PREVIEW_PARAM = "vbpreview";

export const DEFAULT_BUILDER_ORIGINS = ["https://vibebuild.cc", "https://www.vibebuild.cc", "https://vibebuild-web.fly.dev"];

export const builderOrigins = (value) => {
  const list = String(value || "").split(",").map((s) => s.trim()).filter((s) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s));
  return list.length ? list : DEFAULT_BUILDER_ORIGINS;
};

/**
 * origins: who may be told. inline: the page is a copy without an origin of its own, where some failures are the preview
 * frame's doing (storage, history and fetch refusals), not the app's.
 */
export function reporterScript(origins, { inline = false } = {}) {
  const list = JSON.stringify(origins).replace(/</g, "\\u003c");
  return `<script>(function(){
if(window.parent===window)return;
var ok=${list},inline=${inline ? "true" : "false"},to=null,wait=[],seen={},count=0,pressed='';
var noise=/ResizeObserver loop|^Script error\\.?$|NotAllowedError|AbortError|sandbox/i;
var frameOnly=/SecurityError|about:srcdoc|origin \\(?'null'|Failed to fetch|Failed to parse URL|ServiceWorker|denied in this context|operation is insecure/i;
function send(){while(to&&wait.length)window.parent.postMessage(wait.shift(),to)}
function report(m){m=String(m).slice(0,300);if(!m||count>=5||seen['_'+m]||noise.test(m)||(inline&&frameOnly.test(m)))return;seen['_'+m]=1;count++;wait.push({vb:'preview-error',message:m,after:pressed});send()}
window.addEventListener('message',function(e){if(e.source!==window.parent||!e.data||e.data.vb!=='preview-hello'||ok.indexOf(e.origin)<0)return;to=e.origin;send()});
window.addEventListener('click',function(e){var t=e.target&&e.target.closest&&e.target.closest('button,a,[role=button],input,select,[onclick]');if(!t)return;var field=/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName),press=t.tagName==='INPUT'&&/^(button|submit|reset)$/.test(t.type);pressed=String(t.getAttribute('aria-label')||(press?t.value:'')||(field?'':t.innerText)||t.id||'').replace(/\\s+/g,' ').trim().slice(0,40)},true);
window.addEventListener('error',function(e){if(e&&e.message)report(e.message)});
window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;var m=r&&r.message?(r.name?r.name+': ':'')+r.message:String(r);report('Unhandled promise rejection: '+m)});
})();</script>`;
}

/** Puts a script ahead of everything the app runs, without pushing the doctype off the top of the page. */
export function injectEarly(html, script) {
  const at = /<head(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const cut = at ? at.index + at[0].length : 0;
  return html.slice(0, cut) + script + html.slice(cut);
}
