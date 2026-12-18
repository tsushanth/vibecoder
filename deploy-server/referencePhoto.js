// A creator's reference picture is an input to a build, but the builder used to leave it in the app's files, so published
// sites hold a copy named reference.png (with whatever the camera wrote into it). Those requests are answered 404 unless the
// site itself displays a file of that name. Nothing stored is changed.

const NAME = "reference.png";

/**
 * Answers 404 (through `notFound`) and returns true when the request could reach a reference.png that this site does not
 * itself display. Call it before anything is read for a request, so no fallback can hand the picture out.
 */
export function createReferenceGuard(siteShows, notFound) {
  return async function blocked(subdomain, requestPath, res) {
    if (!isReferencePictureRequest(requestPath) || (await siteShows(subdomain))) return false;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(404).type("html").send(notFound());
    return true;
  };
}

/**
 * Whether a request path could reach a stored reference.png: any folder, any letter case, percent encoding (also doubled),
 * backslashes, and whatever the storage client's URL handling drops (control characters, a query or fragment, a trailing slash).
 */
export function isReferencePictureRequest(requestPath) {
  let p = String(requestPath ?? "");
  for (let i = 0; i < 4; i++) {
    const next = p.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === p) break;
    p = next;
  }
  return p
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .toLowerCase()
    .split(/[/\\?#]/)
    .some((segment) => segment.replace(/^[ .]+|[ .]+$/g, "") === NAME);
}

// The name used as an address: quoted, in url( ), after "=", or as the end of a path that starts one of those ways. A mention
// in prose or a comment ("colours taken from reference.png") is not the site showing the picture.
const USE = /(?:["'`(=]|,\s)\s*(?:[^"'`()<>\s=,]*\/)?reference\.png(?![\w-])/i;

export const referencesPicture = (text) => USE.test(String(text ?? ""));

const TEXT_FILE = /\.(?:html?|css|js|mjs|json|svg|webmanifest)$/i;
const CACHE_MS = 60_000;
const CACHE_MAX = 500;

/**
 * Whether a site's own pages, styles or scripts use reference.png. `list(subdomain)` gives its storage paths and
 * `read(path)` a file's text. Anything that cannot be read counts as "does not": the picture stays blocked.
 */
export function createReferenceCheck({ list, read, now = () => Date.now() }) {
  const cache = new Map(); // subdomain -> { shows, until }
  return async function siteShowsPicture(subdomain) {
    const hit = cache.get(subdomain);
    if (hit && hit.until > now()) return hit.shows;
    let shows = false;
    try {
      for (const path of await list(subdomain)) {
        if (!TEXT_FILE.test(path)) continue;
        if (referencesPicture(await read(path))) { shows = true; break; }
      }
    } catch {
      return false; // not remembered, so the next request looks again
    }
    cache.delete(subdomain);
    cache.set(subdomain, { shows, until: now() + CACHE_MS });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return shows;
  };
}
