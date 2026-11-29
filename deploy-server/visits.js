// Visit counts for published apps: one number per app per UTC day (table vibebuild_app_visits), nothing about the visitor.
//
// A visit is a published page that actually ran in a visible browser tab: a few lines of script in the page call
// POST /__vb/visit on the app's own address. Not counted:
//   - bots: link previewers, crawlers and automated browsers (user agent, navigator.webdriver), and anything that never runs script;
//   - the creator's own browser: opening the app from VibeBuild adds a signed ?vb_own= link, which sets a cookie here
//     (backend/lib/ownerVisit.js makes it, same format);
//   - pages shown inside a frame (thumbnails and previews) and views inside the VibeBuild app;
//   - the same browser again within 30 minutes, and more than 30 a day from one address to one app.
// The two limits use a keyed digest of address and user agent held in memory only, with a key that is random per process and
// replaced daily. No address or user agent is stored or logged.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const BEACON_PATH = "/__vb/visit";
export const OWNER_PARAM = "vb_own";
export const OWNER_COOKIE = "__Host-vb_own"; // __Host- cookies cannot be set for the whole domain by another published app
const APP_PACKAGE = "com.kreativekoala.vibecoder";
const REPEAT_MS = 30 * 60_000;
const PER_ADDRESS_PER_DAY = 30;
const DAY_MS = 24 * 60 * 60_000;

// "cubot" is a phone brand, not a bot.
const BOT_UA = /(?<!cu)bot|crawl|spider|slurp|preview|headless|lighthouse|pagespeed|phantomjs|puppeteer|playwright|selenium|webdriver|facebookexternalhit|whatsapp\/|telegrambot|bingpreview|python|curl\/|wget|httpclient|okhttp|axios|node-fetch|go-http|java\/|libwww|scrapy|monitor|uptime|pingdom|screenshot|scanner|validator|google-inspectiontool|gptbot|claude|anthropic|bytespider/i;

export function isBotUserAgent(ua) {
  return typeof ua !== "string" || !/^mozilla\//i.test(ua) || BOT_UA.test(ua);
}

export function ownerMac(secret, subdomain, expiresAt) {
  return createHmac("sha256", secret).update(`vb-own:v1:${subdomain}:${expiresAt}`).digest("base64url").slice(0, 32);
}

export function isOwnerToken(secret, subdomain, token, nowMs = Date.now()) {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{32})$/.exec(typeof token === "string" ? token : "");
  if (!secret || !m || Number(m[1]) * 1000 < nowMs) return false;
  const given = Buffer.from(m[2]);
  const want = Buffer.from(ownerMac(secret, subdomain, m[1]));
  return given.length === want.length && timingSafeEqual(given, want);
}

export const BEACON_SCRIPT = `<script>(function(){try{if(window.top!==window.self||navigator.webdriver)return;var done=false;function go(){if(done||document.visibilityState!=="visible")return;done=true;if(navigator.sendBeacon)navigator.sendBeacon("${BEACON_PATH}");else fetch("${BEACON_PATH}",{method:"POST",keepalive:true}).catch(function(){})}document.addEventListener("visibilitychange",go);go()}catch(e){}})();</script>`;

// Second beacon, used only when the visit events are switched on (VISIT_EVENTS_ENABLED): the same script, plus a coarse class of
// where the visitor came from (the host of document.referrer, mapped to one word; the address itself is never sent or stored).
export const BEACON_SCRIPT_V2 = `<script>(function(){try{if(window.top!==window.self||navigator.webdriver)return;var done=false;function kind(){try{var r=document.referrer;if(!r)return"none";var h=new URL(r).hostname.toLowerCase();if(h===window.location.hostname.toLowerCase())return"self";if(/(^|\\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia|brave)\\./.test(h)||h==="search.brave.com")return"search";if(/(^|\\.)(facebook|instagram|twitter|linkedin|reddit|tiktok|youtube|pinterest)\\.com$|^(t\\.co|x\\.com|lnkd\\.in|fb\\.me)$/.test(h))return"social";if(/(^|\\.)(whatsapp\\.com|wa\\.me|telegram\\.org|t\\.me|discord\\.com|slack\\.com|signal\\.org|messenger\\.com)$/.test(h))return"messaging";return"other"}catch(e){return"none"}}function go(){if(done||document.visibilityState!=="visible")return;done=true;var p="${BEACON_PATH}?r="+kind();if(navigator.sendBeacon)navigator.sendBeacon(p);else fetch(p,{method:"POST",keepalive:true}).catch(function(){})}document.addEventListener("visibilitychange",go);go()}catch(e){}})();</script>`;

export const REFERRER_KINDS = ["none", "self", "search", "social", "messaging", "other"];

/** The same classification as the second beacon, server side (tests, and a check of what the browser sends). */
export function referrerKind(referrer, ownHost = "") {
  try {
    if (!referrer) return "none";
    const h = new URL(referrer).hostname.toLowerCase();
    if (h === String(ownHost).toLowerCase()) return "self";
    if (/(^|\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia|brave)\./.test(h) || h === "search.brave.com") return "search";
    if (/(^|\.)(facebook|instagram|twitter|linkedin|reddit|tiktok|youtube|pinterest)\.com$|^(t\.co|x\.com|lnkd\.in|fb\.me)$/.test(h)) return "social";
    if (/(^|\.)(whatsapp\.com|wa\.me|telegram\.org|t\.me|discord\.com|slack\.com|signal\.org|messenger\.com)$/.test(h)) return "messaging";
    return "other";
  } catch { return "none"; }
}

export function injectBeacon(html, script = BEACON_SCRIPT) {
  const at = html.lastIndexOf("</body>");
  return at === -1 ? html + script : html.slice(0, at) + script + html.slice(at);
}

// The owner cookie carries a signed expiry (same key as the link that sets it, a different purpose), so it cannot be typed in by hand.
// The literal value 1 (set before the cookie was signed) still keeps that browser out of the count, but is never trusted for an owner event.
export const OWNER_COOKIE_TTL_SECONDS = 365 * 24 * 60 * 60; // a year, like the old cookie, so a gap or a rollback does not turn creators into visitors
const cookieMac = (secret, subdomain, expiresAt) => createHmac("sha256", secret).update(`vb-own-cookie:v1:${subdomain}:${expiresAt}`).digest("base64url").slice(0, 32);
export function ownerCookieValue(secret, subdomain, nowMs = Date.now()) {
  const exp = Math.floor(nowMs / 1000) + OWNER_COOKIE_TTL_SECONDS;
  return `${exp}.${cookieMac(secret, subdomain, exp)}`;
}
/** "signed" (valid, unexpired, for this app), "legacy" (the old literal cookie) or null. Anything else is treated as no cookie. */
function ownerCookieKind(req, secret, subdomain, nowMs) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const c = part.trim();
    if (!c.startsWith(`${OWNER_COOKIE}=`)) continue;
    const value = c.slice(OWNER_COOKIE.length + 1);
    if (value === "1") return "legacy";
    const m = /^(\d{1,12})\.([A-Za-z0-9_-]{32})$/.exec(value);
    if (!secret || !m || Number(m[1]) * 1000 < nowMs) continue;
    const given = Buffer.from(m[2]); const want = Buffer.from(cookieMac(secret, subdomain, m[1]));
    if (given.length === want.length && timingSafeEqual(given, want)) return "signed";
  }
  return null;
}

// Behind the custom-domain proxy the connection comes from the proxy, which says who the visitor is.
function addressOf(req) {
  const h = req.headers;
  const forwarded = h["x-forwarded-host"] ? h["cf-connecting-ip"] || String(h["x-forwarded-for"] || "").split(",")[0].trim() : "";
  return String(forwarded || h["fly-client-ip"] || req.socket?.remoteAddress || "unknown");
}

/**
 * @param {{ record: (subdomain: string) => Promise<{ error?: any }>, secret: string, onResult?: (error: any) => void, onEvent?: ((e: { subdomain: string, isOwner: boolean, referrerKind: string }) => void) | null, now?: () => number, maxKeys?: number }} deps
 */
export function createVisitCounter({ record, secret, onResult = () => {}, onEvent = null, signedOwnerCookie = () => process.env.VISIT_EVENTS_ENABLED === "true", now = () => Date.now(), maxKeys = 50_000 }) {
  let key = randomBytes(32);
  let keyDay = Math.floor(now() / DAY_MS);
  const recent = new Map(); // digest(address, user agent, app) -> time last counted
  const perAddress = new Map(); // digest(address, app) -> visits counted today
  const ownerPerAddress = new Map(); // digest(address, app) -> owner events written today (a separate quota, so a creator cannot use up the visitors')

  const digest = (...parts) => createHmac("sha256", key).update(parts.join("\n")).digest("base64");
  const keep = (map, k, v) => { map.delete(k); map.set(k, v); while (map.size > maxKeys) map.delete(map.keys().next().value); };

  /** Returns true when the request was an owner link: the response (a redirect to the clean address) has been sent. */
  function handleOwnerLink(req, res, subdomain) {
    const [path, ...rest] = String(req.originalUrl || req.url || "/").split("?");
    const query = new URLSearchParams(rest.join("?"));
    if (!query.has(OWNER_PARAM)) return false;
    if (isOwnerToken(secret, subdomain, query.get(OWNER_PARAM), now())) {
      // The signed value is only issued while the visit events are on; until then the cookie is exactly what it always was.
      const value = signedOwnerCookie() ? ownerCookieValue(secret, subdomain, now()) : "1";
      res.setHeader("Set-Cookie", `${OWNER_COOKIE}=${value}; Path=/; Max-Age=${OWNER_COOKIE_TTL_SECONDS}; Secure; HttpOnly; SameSite=Lax`);
    }
    query.delete(OWNER_PARAM);
    // Always a path on this host: leading slashes and backslashes would otherwise name another site.
    const clean = "/" + path.replace(/^[/\\]+/, "");
    const search = query.toString();
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, search ? `${clean}?${search}` : clean);
    return true;
  }

  /** 'visit' (count it), 'owner' (the creator's own browser: not counted, reported once per 30 minutes) or null. Marks it as seen. */
  function classify(req, subdomain, host) {
    const h = req.headers;
    // The page's own script, from the page's own address.
    let origin;
    try { origin = new URL(h.origin).hostname.toLowerCase(); } catch { return null; }
    if (origin !== host) return null;
    if (h["sec-fetch-site"] && h["sec-fetch-site"] !== "same-origin") return null;
    const ua = h["user-agent"];
    if (isBotUserAgent(ua) || /VibeBuildApp/.test(ua) || h["x-requested-with"] === APP_PACKAGE) return null;
    const t = now();
    const day = Math.floor(t / DAY_MS);
    if (day !== keyDay) { keyDay = day; key = randomBytes(32); recent.clear(); perAddress.clear(); ownerPerAddress.clear(); }
    const address = addressOf(req);
    const cookie = ownerCookieKind(req, secret, subdomain, t);
    if (cookie === "legacy") return null; // out of the count, but nothing is written on the strength of an unsigned cookie
    const from = digest(address, subdomain);
    if (cookie === "signed") {
      const owned = ownerPerAddress.get(from) || 0;
      if (owned >= PER_ADDRESS_PER_DAY) return null; // the daily cap per address applies to owner beacons too, on their own quota
      const owner = digest("owner", address, ua, subdomain);
      if (t - (recent.get(owner) ?? -Infinity) < REPEAT_MS) return null;
      keep(recent, owner, t);
      keep(ownerPerAddress, from, owned + 1);
      return "owner";
    }
    const count = perAddress.get(from) || 0;
    if (count >= PER_ADDRESS_PER_DAY) return null;
    const visitor = digest(address, ua, subdomain);
    if (t - (recent.get(visitor) ?? -Infinity) < REPEAT_MS) return null;
    keep(recent, visitor, t);
    keep(perAddress, from, count + 1);
    return "visit";
  }

  function referrerFromRequest(req) {
    try {
      const r = new URL(String(req.originalUrl || req.url || ""), "http://x").searchParams.get("r");
      return REFERRER_KINDS.includes(r) ? r : "none";
    } catch { return "none"; }
  }

  /** Always answers 204: a visitor's page never sees whether it was counted, or a failure. */
  function handleBeacon(req, res, subdomain, host) {
    res.setHeader("Cache-Control", "no-store");
    res.status(204).end();
    try {
      const kind = subdomain ? classify(req, subdomain, host) : null;
      if (!kind) return Promise.resolve();
      if (onEvent) {
        try { onEvent({ subdomain, isOwner: kind === "owner", referrerKind: referrerFromRequest(req) }); } catch { /* an event must never affect the page or the count */ }
      }
      if (kind === "owner") return Promise.resolve();
      return Promise.resolve(record(subdomain)).then((r) => onResult(r?.error || null), (e) => onResult(e));
    } catch (e) {
      onResult(e);
      return Promise.resolve();
    }
  }

  const shouldCount = (req, subdomain, host) => classify(req, subdomain, host) === "visit";

  return { handleOwnerLink, handleBeacon, shouldCount };
}
