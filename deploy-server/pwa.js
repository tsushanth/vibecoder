// "Add to home screen" for published apps: a web app manifest and two icons, and a link to them in the page. No service worker: a
// service worker outlives an unpublish and would carry over to a reused name, and Chrome does not need one to offer the install.
// What this never does: touch an app that ships its own manifest, add anything to a preview or a page shown in the builder's frame,
// or run unless PWA_INSTALL says so (off by default).
//
//   PWA_INSTALL=on                       every published app
//   PWA_INSTALL=my-app,other-app         only these names (for trying it on one app first)
//   unset / anything else                nothing changes
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MANIFEST_PATH = "/__vb/app.webmanifest";
export const INSTALLED_PATH = "/__vb/pwa-installed";
export const ICON_PATHS = { 192: "/__vb/icon-192.png", 512: "/__vb/icon-512.png" };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;
const PREVIEW_NAME = /^(?:prev|preview)-/;

/** Whether install support is on for this app name. */
export function pwaEnabledFor(subdomain, env = process.env) {
  if (typeof subdomain !== "string" || !SUBDOMAIN.test(subdomain) || PREVIEW_NAME.test(subdomain)) return false;
  const v = String(env.PWA_INSTALL || "").trim().toLowerCase();
  if (v === "on") return true;
  if (!v || v === "off") return false;
  return v.split(",").map((s) => s.trim()).includes(subdomain);
}

const OWN_MANIFEST = /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\bmanifest\b/i;
export const hasOwnManifest = (html) => OWN_MANIFEST.test(html);

const decodeEntities = (s) => s
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'");

/** The page's <title> as plain text, or "". */
export function titleOf(html) {
  const m = /<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(typeof html === "string" ? html : "");
  return m ? decodeEntities(m[1].replace(/<[^>]*>/g, "")).replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim() : "";
}

const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export function themeColorOf(html) {
  const m = /<meta\b[^>]*\bname\s*=\s*["']theme-color["'][^>]*\bcontent\s*=\s*["']([^"']{1,10})["']/i.exec(typeof html === "string" ? html : "");
  return m && COLOR.test(m[1]) ? m[1] : null;
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The manifest object. The name is the page title as plain text (JSON encoding keeps it a string), cut short. */
export function buildManifest({ subdomain, html = "" }) {
  const name = cut(titleOf(html) || subdomain, 45);
  const color = themeColorOf(html) || "#111111";
  return {
    name,
    short_name: name.slice(0, 12).trimEnd(), // the launcher cuts the label itself; no ellipsis of ours
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: color,
    theme_color: color,
    icons: [
      { src: ICON_PATHS[192], sizes: "192x192", type: "image/png", purpose: "any" },
      { src: ICON_PATHS[512], sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}

const LINKS = `<link rel="manifest" href="${MANIFEST_PATH}"><link rel="apple-touch-icon" href="${ICON_PATHS[192]}">`;
// The page tells us when the browser says the app was installed (names only, nothing about the visitor).
export const INSTALLED_SCRIPT = `<script>(function(){try{if(window.top!==window.self)return;window.addEventListener("appinstalled",function(){try{if(navigator.sendBeacon)navigator.sendBeacon("${INSTALLED_PATH}")}catch(e){}})}catch(e){}})();</script>`;

/** Adds the manifest link (and the installed signal) to an HTML page; returns it unchanged when the app has its own manifest. */
export function injectPwa(html) {
  if (typeof html !== "string" || hasOwnManifest(html)) return html;
  const withLinks = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + LINKS) : LINKS + html;
  const at = withLinks.lastIndexOf("</body>");
  return at === -1 ? withLinks + INSTALLED_SCRIPT : withLinks.slice(0, at) + INSTALLED_SCRIPT + withLinks.slice(at);
}

const ICON_FILES = Object.fromEntries([192, 512].map((n) => [n, fs.readFileSync(path.join(HERE, "pwa", `icon-${n}.png`))]));

/**
 * Registers the three routes on `app`. `siteFor(req)` -> { subdomain, host }, `readIndex(subdomain)` -> the app's index.html text
 * (or null), `record()` writes one pwa_installed event. Each route answers 404 for an app that is not enabled.
 */
export function mountPwa(app, { siteFor, readIndex, record, env = process.env, now = () => Date.now() }) {
  const cache = new Map(); // subdomain -> { manifest, until }
  const TTL = 5 * 60_000;
  const enabled = (req) => { const s = siteFor(req); return s.subdomain && pwaEnabledFor(s.subdomain, env) ? s : null; };

  app.get(MANIFEST_PATH, async (req, res) => {
    const site = enabled(req);
    if (!site) return res.status(404).end();
    let hit = cache.get(site.subdomain);
    if (!hit || hit.until < now()) {
      let html = "";
      try { html = (await readIndex(site.subdomain)) || ""; } catch { /* the name alone is used */ }
      hit = { manifest: buildManifest({ subdomain: site.subdomain, html }), until: now() + TTL };
      cache.delete(site.subdomain); cache.set(site.subdomain, hit);
      while (cache.size > 500) cache.delete(cache.keys().next().value);
    }
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(JSON.stringify(hit.manifest));
  });

  for (const size of [192, 512]) {
    app.get(ICON_PATHS[size], (req, res) => {
      if (!enabled(req)) return res.status(404).end();
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(ICON_FILES[size]);
    });
  }

  // At most a few events a minute per app and a few hundred in all: a page can post this URL, so it must not be a way to fill a table.
  const perApp = new Map(); let windowStart = 0; let total = 0;
  app.post(INSTALLED_PATH, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(204).end();
    try {
      const site = enabled(req);
      if (!site) return;
      let origin; try { origin = new URL(req.headers.origin).hostname.toLowerCase(); } catch { return; }
      if (origin !== site.host) return;
      const t = now();
      if (t - windowStart > 60_000) { windowStart = t; total = 0; perApp.clear(); }
      const n = perApp.get(site.subdomain) || 0;
      if (n >= 3 || total >= 100) return;
      perApp.set(site.subdomain, n + 1); total += 1;
      Promise.resolve(record()).catch(() => {});
    } catch { /* never visible to the page */ }
  });
}
