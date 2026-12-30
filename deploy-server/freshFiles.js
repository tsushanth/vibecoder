// A page just changed through POST /deploy-file (a quick edit) is served from memory for a short while, so the next load shows the
// new file at once instead of a copy the storage layer may still hand out for a few seconds. A full deploy or removal of the site
// drops its entries. One machine serves the previews; with more, a machine without the entry simply reads storage as before.
export function createFreshFiles({ ttlMs = 120_000, maxEntries = 200, now = () => Date.now() } = {}) {
  const map = new Map(); // "sub/path" -> { buf, until }
  return {
    set(storagePath, buf) {
      map.delete(storagePath);
      map.set(storagePath, { buf, until: now() + ttlMs });
      while (map.size > maxEntries) map.delete(map.keys().next().value);
    },
    get(storagePath) {
      const e = map.get(storagePath);
      if (!e) return null;
      if (e.until <= now()) { map.delete(storagePath); return null; }
      return e.buf;
    },
    clear(subdomain) {
      for (const k of [...map.keys()]) if (k.startsWith(`${subdomain}/`)) map.delete(k);
    },
    get size() { return map.size; },
  };
}

// The one file a quick edit may replace: an HTML page inside the site, by a plain relative path.
export function safePagePath(p) {
  if (typeof p !== "string" || p.length > 200 || p.includes("\\") || p.startsWith("/")) return null;
  const parts = p.split("/");
  if (parts.some((s) => !s || s === "." || s === ".." || s.startsWith(".") || !/^[A-Za-z0-9._-]+$/.test(s))) return null;
  return /\.html?$/i.test(p) ? p : null;
}
