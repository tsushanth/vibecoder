// Errors a generated app throws while its maker looks at it in the preview frame, and the "Fix this" that sends them.
//
// The frame and this page talk by postMessage: the page says hello, the reporter in the frame answers with what the app threw.
// A site frame gets the reporter from the deploy server (asked for with ?vbpreview=1); the inline copy gets it here. The
// script below is the same one as deploy-server/previewErrors.js (a test keeps the two identical).
//
// Everything that comes out of the frame is the app's own text: it is shown as text, bounded, and the server treats it as data.

export const PREVIEW_PARAM = 'vbpreview';
export const PREVIEW_HELLO = { vb: 'preview-hello' } as const;
export const MAX_PREVIEW_ERRORS = 5;

export interface PreviewError {
  message: string;
  /** The label of the control pressed last, or empty. */
  after: string;
}

export function reporterScript(origins: string[], { inline = false }: { inline?: boolean } = {}): string {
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

/** The inline preview document with the reporter ahead of the app. */
export function withErrorReporter(html: string, builderOrigin: string): string {
  const at = /<head(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const cut = at ? at.index + at[0].length : 0;
  return html.slice(0, cut) + reporterScript([builderOrigin], { inline: true }) + html.slice(cut);
}

/** The app's own site, asked to report errors. */
export function reportingUrl(siteUrl: string): string {
  const u = new URL(siteUrl);
  u.searchParams.set(PREVIEW_PARAM, '1');
  return u.toString();
}

/** One error out of a frame message, or null for anything else. */
export function readPreviewMessage(data: unknown): PreviewError | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.vb !== 'preview-error' || typeof d.message !== 'string') return null;
  const flat = (v: string, max: number) => v.slice(0, max * 2).replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, max);
  const message = flat(d.message, 300);
  if (!message) return null;
  return { message, after: typeof d.after === 'string' ? flat(d.after, 60) : '' };
}

/** The list with one more error, without repeats and bounded. Returns the same list when nothing changed. */
export function addPreviewError(list: PreviewError[], error: PreviewError): PreviewError[] {
  if (list.length >= MAX_PREVIEW_ERRORS || list.some((e) => e.message === error.message)) return list;
  return [...list, error];
}

/** The error as one short line for the change the person sends. */
export function shortError(error: PreviewError): string {
  const m = error.message.replace(/^Uncaught\s+/, '');
  return m.length <= 120 ? m : `${m.slice(0, 119)}\u2026`;
}
