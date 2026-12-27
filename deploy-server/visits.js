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
//
// Visitor analytics (same request, same exclusions): every counted page load is also a page view, sent with the visitor id the
// page keeps in localStorage on the app's own address (32 random hex characters made in the browser, never derived from the
// address or user agent). The database stores only a hash of it salted with the project id (vibebuild_record_app_view), which
// gives unique and returning visitors per app. Apps can also count named events with window.vibeTrack("name") (also vibe.track
// when the vibe SDK is loaded): a short name, no properties, POST /__vb/event. No address or user agent is stored.
//
// Share sources (2026-12-27): links the VibeBuild app shares carry ?vb_src=<source> (share sheet, QR code, WhatsApp, Telegram, copied
// link). The page script reads it once, takes it off the address bar (so a link copied from the browser does not pass it on), and sends
// it with the visit. A counted visit with a source on the closed list VISIT_SOURCES adds one to that app's count for that source and
// UTC day (vibebuild_app_visit_sources). Nothing else about the visitor or the link is kept.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const BEACON_PATH = "/__vb/visit";
export const EVENT_PATH = "/__vb/event";
export const VISITOR_KEY = "__vb_vid";
export const OWNER_PARAM = "vb_own";
export const SOURCE_PARAM = "vb_src";
// The closed list of share sources (the Android app's ShareLinks.SOURCES): anything else is a visit without a source.
export const VISIT_SOURCES = Object.freeze(["share", "qr", "whatsapp", "telegram", "copy"]);
const SOURCE_SET = new Set(VISIT_SOURCES);
export const OWNER_COOKIE = "__Host-vb_own"; // __Host- cookies cannot be set for the whole domain by another published app
const APP_PACKAGE = "com.kreativekoala.vibecoder";
const REPEAT_MS = 30 * 60_000;
const PER_ADDRESS_PER_DAY = 30;
const VIEWS_PER_ADDRESS_PER_DAY = 300;
const EVENTS_PER_ADDRESS_PER_DAY = 500;
const VID = /^[0-9a-f]{32}$/;
const EVENT_NAME = /^[a-z0-9_-]{1,40}$/;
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

// The id is read or made once per page; storage that is blocked (private modes, sandboxing) just means no id: a page view only.
export const BEACON_SCRIPT = `<script>(function(){try{if(window.top!==window.self||navigator.webdriver)return;var v="";try{v=localStorage.getItem("${VISITOR_KEY}")||"";if(!/^[0-9a-f]{32}$/.test(v)){var b=new Uint8Array(16);crypto.getRandomValues(b);v="";for(var i=0;i<16;i++)v+=(b[i]<16?"0":"")+b[i].toString(16);localStorage.setItem("${VISITOR_KEY}",v)}}catch(e){v=""}function send(p,d){try{if(navigator.sendBeacon&&navigator.sendBeacon(p,d))return;fetch(p,{method:"POST",keepalive:true,body:d}).catch(function(){})}catch(e){}}var n=0;window.vibeTrack=function(name){try{name=String(name==null?"":name).toLowerCase().replace(/[^a-z0-9_-]+/g,"_").replace(/^_+|_+$/g,"").slice(0,40);if(!name||++n>100)return;send("${EVENT_PATH}","e="+name)}catch(e){}};function hook(){try{if(window.vibe&&typeof window.vibe==="object"&&!window.vibe.track)window.vibe.track=window.vibeTrack}catch(e){}}hook();try{window.addEventListener("load",hook)}catch(e){}var s="";try{var q=new URLSearchParams(location.search);s=q.get("${SOURCE_PARAM}")||"";if(q.has("${SOURCE_PARAM}")){q.delete("${SOURCE_PARAM}");var r=q.toString();history.replaceState(history.state,"",location.pathname+(r?"?"+r:"")+location.hash)}if(!/^[a-z]{1,16}$/.test(s))s=""}catch(e){}var done=false;function go(){if(done||document.visibilityState!=="visible")return;done=true;send("${BEACON_PATH}","v="+v+(s?"&s="+s:""))}document.addEventListener("visibilitychange",go);go()}catch(e){}})();</script>`;

export function injectBeacon(html) {
  const at = html.lastIndexOf("</body>");
  return at === -1 ? html + BEACON_SCRIPT : html.slice(0, at) + BEACON_SCRIPT + html.slice(at);
}

const hasOwnerCookie = (req) => String(req.headers.cookie || "").split(";").some((c) => c.trim() === `${OWNER_COOKIE}=1`);

// Behind the custom-domain proxy the connection comes from the proxy, which says who the visitor is.
function addressOf(req) {
  const h = req.headers;
  const forwarded = h["x-forwarded-host"] ? h["cf-connecting-ip"] || String(h["x-forwarded-for"] || "").split(",")[0].trim() : "";
  return String(forwarded || h["fly-client-ip"] || req.socket?.remoteAddress || "unknown");
}

/**
 * recordSource (optional): one visit that came through a share source (VISIT_SOURCES); called only for a counted visit.
 * @param {{ record: (subdomain: string) => Promise<{ error?: any }>, recordSource?: (subdomain: string, source: string) => Promise<{ error?: any }>, recordView?: (subdomain: string, visitorId: string | null) => Promise<{ error?: any }>,
 *   recordEvent?: (subdomain: string, name: string) => Promise<{ error?: any }>, secret: string, onResult?: (error: any) => void,
 *   onAnalytics?: (error: any) => void, now?: () => number, maxKeys?: number }} deps
 */
export function createVisitCounter({ record, recordSource, recordView, recordEvent, secret, onResult = () => {}, onAnalytics = () => {}, now = () => Date.now(), maxKeys = 50_000 }) {
  let key = randomBytes(32);
  let keyDay = Math.floor(now() / DAY_MS);
  const recent = new Map(); // digest(address, user agent, app) -> time last counted
  const perAddress = new Map(); // digest(address, app) -> visits counted today
  const viewsPerAddress = new Map(); // digest(address, app) -> page views counted today
  const eventsPerAddress = new Map(); // digest(address, app) -> events counted today

  const digest = (...parts) => createHmac("sha256", key).update(parts.join("\n")).digest("base64");
  const keep = (map, k, v) => { map.delete(k); map.set(k, v); while (map.size > maxKeys) map.delete(map.keys().next().value); };

  /** Returns true when the request was an owner link: the response (a redirect to the clean address) has been sent. */
  function handleOwnerLink(req, res, subdomain) {
    const [path, ...rest] = String(req.originalUrl || req.url || "/").split("?");
    const query = new URLSearchParams(rest.join("?"));
    if (!query.has(OWNER_PARAM)) return false;
    if (isOwnerToken(secret, subdomain, query.get(OWNER_PARAM), now())) {
      res.setHeader("Set-Cookie", `${OWNER_COOKIE}=1; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`);
    }
    query.delete(OWNER_PARAM);
    // Always a path on this host: leading slashes and backslashes would otherwise name another site.
    const clean = "/" + path.replace(/^[/\\]+/, "");
    const search = query.toString();
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, search ? `${clean}?${search}` : clean);
    return true;
  }

  // The page's own script, from the page's own address, in a person's browser, not the creator's and not the VibeBuild app.
  function fromVisitor(req, host) {
    const h = req.headers;
    let origin;
    try { origin = new URL(h.origin).hostname.toLowerCase(); } catch { return false; }
    if (origin !== host) return false;
    if (h["sec-fetch-site"] && h["sec-fetch-site"] !== "same-origin") return false;
    const ua = h["user-agent"];
    if (isBotUserAgent(ua) || /VibeBuildApp/.test(ua) || h["x-requested-with"] === APP_PACKAGE) return false;
    if (hasOwnerCookie(req)) return false;
    return true;
  }

  function rollDay() {
    const day = Math.floor(now() / DAY_MS);
    if (day !== keyDay) { keyDay = day; key = randomBytes(32); recent.clear(); perAddress.clear(); viewsPerAddress.clear(); eventsPerAddress.clear(); }
  }

  // Counts against a per-address daily allowance; false once it is used up.
  function allow(map, req, subdomain, max) {
    const from = digest(addressOf(req), subdomain);
    const count = map.get(from) || 0;
    if (count >= max) return false;
    keep(map, from, count + 1);
    return true;
  }

  /** Whether this beacon request is a visit to count. Marks it as counted. */
  function shouldCount(req, subdomain, host) {
    if (!fromVisitor(req, host)) return false;
    rollDay();
    return countVisit(req, subdomain);
  }

  function countVisit(req, subdomain) {
    const t = now();
    const address = addressOf(req);
    const visitor = digest(address, req.headers["user-agent"], subdomain);
    if (t - (recent.get(visitor) ?? -Infinity) < REPEAT_MS) return false;
    const from = digest(address, subdomain);
    const count = perAddress.get(from) || 0;
    if (count >= PER_ADDRESS_PER_DAY) return false;
    keep(recent, visitor, t);
    keep(perAddress, from, count + 1);
    return true;
  }

  const settle = (p, done) => Promise.resolve(p).then((r) => done(r?.error || null), (e) => done(e));

  /** Always answers 204: a visitor's page never sees whether it was counted, or a failure. */
  function handleBeacon(req, res, subdomain, host) {
    res.setHeader("Cache-Control", "no-store");
    res.status(204).end();
    try {
      if (!subdomain || !fromVisitor(req, host)) return Promise.resolve();
      rollDay();
      const jobs = [];
      if (recordView && allow(viewsPerAddress, req, subdomain, VIEWS_PER_ADDRESS_PER_DAY)) {
        jobs.push(settle(recordView(subdomain, visitorIdOf(req.body)), onAnalytics));
      }
      if (countVisit(req, subdomain)) {
        jobs.push(settle(record(subdomain), onResult));
        const source = recordSource ? sourceOf(req.body) : null;
        if (source) jobs.push(settle(recordSource(subdomain, source), onAnalytics));
      }
      return Promise.all(jobs).then(() => {});
    } catch (e) {
      onResult(e);
      return Promise.resolve();
    }
  }

  /** A named event from the app (window.vibeTrack). Same exclusions as a visit; always 204. */
  function handleEvent(req, res, subdomain, host) {
    res.setHeader("Cache-Control", "no-store");
    res.status(204).end();
    try {
      const name = eventNameOf(req.body);
      if (!recordEvent || !subdomain || !name || !fromVisitor(req, host)) return Promise.resolve();
      rollDay();
      if (!allow(eventsPerAddress, req, subdomain, EVENTS_PER_ADDRESS_PER_DAY)) return Promise.resolve();
      return settle(recordEvent(subdomain, name), onAnalytics);
    } catch (e) {
      onAnalytics(e);
      return Promise.resolve();
    }
  }

  return { handleOwnerLink, handleBeacon, handleEvent, shouldCount };
}

// The beacon body is a tiny form string ("v=<id>[&s=<source>]" or "e=<name>"), sent as text by navigator.sendBeacon.
function field(body, name) {
  if (typeof body !== "string" || body.length > 200) return null;
  return new URLSearchParams(body).get(name);
}

export function visitorIdOf(body) {
  const v = field(body, "v");
  return v && VID.test(v) ? v : null;
}

export function eventNameOf(body) {
  const e = field(body, "e");
  return e && EVENT_NAME.test(e) ? e : null;
}

export function sourceOf(body) {
  const s = field(body, "s");
  return s && SOURCE_SET.has(s) ? s : null;
}
