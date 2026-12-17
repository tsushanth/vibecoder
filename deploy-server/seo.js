// What search engines may index on a published app's address (Search Console: "Duplicate without user-selected canonical").
//
// - Platform-internal paths are never indexed: everything under /__vb/ (manifest, icons, install signal, visit beacon), the
//   server's own GET endpoints (/health, /deployments; on an app's address these answer before the app could) and the path-based copy of every app (/p/<name>/...).
//   They get `X-Robots-Tag: noindex`, and a GET to an unknown /__vb/ path answers 404 instead of falling back to the app's page.
// - The app's own pages stay indexable. Each HTML page gets a self-referencing canonical without the query string, so share
//   links (?ref=, ?utm_*, ?vbpreview=1) count as the same page. A page that already declares a canonical is left alone.
export const NOINDEX = "noindex";
export const VB_PREFIX = "/__vb/";

// Only routes that win over the app on every host. POST-only routes (/deploy, /cleanup) are left out: a GET there is the app's.
const SERVER_PATHS = new Set(["/health", "/deployments"]);

/** Whether a request path belongs to the platform rather than to the app. */
export function isInternalPath(p) {
  if (typeof p !== "string") return false;
  const lower = p.toLowerCase();
  return lower === "/__vb" || lower.startsWith(VB_PREFIX) || lower.startsWith("/p/")
    || SERVER_PATHS.has(lower);
}

/** Express middleware: marks internal paths noindex (all methods, every status). */
export function noindexInternal(req, res, next) {
  if (isInternalPath(req.path)) res.setHeader("X-Robots-Tag", NOINDEX);
  next();
}

/** Registered after every real /__vb/ route: anything else there is not a page of the app. */
export function unknownInternal(_req, res) {
  res.setHeader("X-Robots-Tag", NOINDEX);
  res.setHeader("Cache-Control", "no-store");
  res.status(404).type("text/plain").send("Not found");
}

const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** https://<host><path> with no query or fragment; "/index.html" becomes "/". null for a host that is not a plain hostname. */
export function canonicalUrl(host, reqPath) {
  if (typeof host !== "string" || !HOST.test(host)) return null;
  let p = typeof reqPath === "string" && reqPath.startsWith("/") ? reqPath : "/";
  p = p.replace(/\/index\.html?$/i, "/");
  let url;
  try { url = new URL(p, `https://${host}`); } catch { return null; }
  if (url.host !== host) return null;
  return `https://${host}${url.pathname}`;
}

const OWN_CANONICAL = /<link\b[^>]*\brel\s*=\s*["']?\s*canonical\b/i;
export const hasOwnCanonical = (html) => OWN_CANONICAL.test(html);

/** Adds <link rel="canonical"> right after <head>; unchanged when the page has its own or there is no usable URL. */
export function injectCanonical(html, href) {
  if (typeof html !== "string" || !href || hasOwnCanonical(html)) return html;
  const tag = `<link rel="canonical" href="${escapeAttr(href)}">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + tag) : tag + html;
}
