// What the builder's preview frame loads.
//
// The bundle is normally shown as an inline document in a frame that may only run scripts. Such a document has no origin, so
// the browser refuses it localStorage: withStorageShim gives it an in-memory one instead.
//
// An app that uses the platform SDK (vibe.api, vibe.db, vibe.auth, ...) cannot work in that frame at all: the SDK reads the
// app id from the address, and the platform answers only the app's own address. Every build is already put on such an
// address (the preview site, or the published one), so those apps are framed from there.

export function usesPlatform(files: { path: string }[]): boolean {
  return files.some((f) => /(^|\/)vibe(-verify)?\.js$/.test(f.path));
}

/** The address only if it is a generated app's own https site. The builder's own address is never framed with its origin. */
export function appSiteUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return /^(?!www\.)[a-z0-9-]+\.vibebuild\.cc$/.test(u.hostname) ? `${u.origin}/` : null;
  } catch {
    return null;
  }
}

// Runs inside the preview document, before the app. Only replaces storage the browser refuses; it lasts until the reload.
const STORAGE_SHIM = `<script>(function(){
function store(){var d=new Map();
var api={getItem:function(k){k=String(k);return d.has(k)?d.get(k):null},setItem:function(k,v){d.set(String(k),String(v))},removeItem:function(k){d.delete(String(k))},clear:function(){d.clear()},key:function(i){var k=Array.from(d.keys())[i];return k===undefined?null:k}};
Object.defineProperty(api,'length',{configurable:true,get:function(){return d.size}});
return new Proxy(api,{get:function(t,p){return typeof p!=='string'||p in t?t[p]:d.get(p)},set:function(t,p,v){if(!(p in t))d.set(String(p),String(v));return true},deleteProperty:function(t,p){d.delete(p);return true},has:function(t,p){return p in t||d.has(p)},ownKeys:function(){return Array.from(d.keys())},getOwnPropertyDescriptor:function(t,p){if(d.has(p))return{value:d.get(p),writable:true,enumerable:true,configurable:true}}})}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].getItem('');return}catch(e){}try{Object.defineProperty(window,n,{configurable:true,value:store()})}catch(e){}});
})();</script>`;

export function withStorageShim(html: string): string {
  const at = /<head(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const cut = at ? at.index + at[0].length : 0;
  return html.slice(0, cut) + STORAGE_SHIM + html.slice(cut);
}

// The preview site is deployed shortly after a new build is handed to the browser, so it may not be there on the first ask.
export const PREVIEW_POLL_DELAYS_MS = [0, 3000, 5000, 10000, 20000];

/** Asks until the project has a site address, then reports it once. Returns a function that stops asking. */
export function pollSiteUrl(
  load: () => Promise<{ previewUrl?: string | null; publishedUrl?: string | null }>,
  found: (url: string) => void,
  delays: number[] = PREVIEW_POLL_DELAYS_MS
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = (i: number) => {
    if (stopped || i >= delays.length) return;
    timer = setTimeout(async () => {
      let url: string | null = null;
      try {
        const r = await load();
        url = appSiteUrl(r.publishedUrl) ?? appSiteUrl(r.previewUrl);
      } catch {
        // not there yet, or an older backend: keep the inline preview
      }
      if (stopped) return;
      if (url) found(url);
      else ask(i + 1);
    }, delays[i]);
  };
  ask(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
