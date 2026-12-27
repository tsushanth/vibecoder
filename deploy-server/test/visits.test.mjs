import { test } from "node:test";
import assert from "node:assert/strict";
import { BEACON_SCRIPT, OWNER_COOKIE, VISIT_SOURCES, createVisitCounter, eventNameOf, injectBeacon, isBotUserAgent, isOwnerToken, ownerMac, sourceOf, visitorIdOf } from "../visits.js";

const CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const SECRET = "shared-test-secret";
const HOST = "my-app.vibebuild.cc";

const request = (headers = {}) => ({ headers: { host: HOST, origin: `https://${HOST}`, "sec-fetch-site": "same-origin", "user-agent": CHROME, "fly-client-ip": "203.0.113.7", ...headers }, socket: {} });
const response = () => { const r = { headers: {}, code: 0, location: null, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, end() {}, redirect(c, to) { r.code = c; r.location = to; } }; return r; };

function setup(opts = {}) {
  let t = Date.parse("2026-12-01T10:00:00Z");
  const saved = []; const results = [];
  const c = createVisitCounter({ record: async (s) => { saved.push(s); return { error: null }; }, secret: SECRET, onResult: (e) => results.push(e), now: () => t, ...opts });
  const hit = async (headers, sub = "my-app", host = HOST) => { const res = response(); await c.handleBeacon(request(headers), res, sub, host); return res; };
  return { c, saved, results, hit, forward: (ms) => { t += ms; }, time: () => t };
}

test("a person's page load is one visit; reloads within 30 minutes are not another", async () => {
  const s = setup();
  assert.equal((await s.hit()).code, 204);
  await s.hit();
  assert.deepEqual(s.saved, ["my-app"]);
  s.forward(31 * 60_000);
  await s.hit();
  await s.hit({ "fly-client-ip": "203.0.113.8" });
  assert.equal(s.saved.length, 3);
});

test("bots, the VibeBuild app, other origins and unknown hosts are not counted", async () => {
  const s = setup();
  const bots = ["", "curl/8.4.0", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/130.0 Safari/537.36",
    "facebookexternalhit/1.1", "WhatsApp/2.23.1 A", "Mozilla/5.0 (compatible; GPTBot/1.0)", "Slackbot-LinkExpanding 1.0", "python-requests/2.31"];
  for (const ua of bots) { assert.equal(isBotUserAgent(ua), true, ua); await s.hit({ "user-agent": ua }); }
  assert.equal(isBotUserAgent(CHROME), false);
  assert.equal(isBotUserAgent("Mozilla/5.0 (Linux; Android 11; CUBOT X30) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36"), false);
  await s.hit({ "user-agent": `${CHROME} VibeBuildApp` });
  await s.hit({ "x-requested-with": "com.kreativekoala.vibecoder" });
  await s.hit({ origin: "https://evil.example" });
  await s.hit({ origin: undefined });
  await s.hit({ "sec-fetch-site": "cross-site" });
  await s.hit({}, null);
  assert.deepEqual(s.saved, []);
});

test("one address cannot add more than 30 visits a day to one app", async () => {
  const s = setup();
  for (let i = 0; i < 50; i++) await s.hit({ "user-agent": `${CHROME} v${i}` });
  assert.equal(s.saved.length, 30);
  s.forward(24 * 60 * 60_000);
  await s.hit();
  assert.equal(s.saved.length, 31);
});

test("the creator's signed link sets a host-only cookie, redirects to the clean address, and is then not counted", async () => {
  const s = setup();
  const exp = Math.floor(s.time() / 1000) + 3600;
  const token = `${exp}.${ownerMac(SECRET, "my-app", exp)}`;
  const res = response();
  assert.equal(s.c.handleOwnerLink({ originalUrl: `/play?level=2&vb_own=${token}`, headers: {} }, res, "my-app"), true);
  assert.equal(res.code, 302);
  assert.equal(res.location, "/play?level=2");
  assert.match(res.headers["Set-Cookie"], /^__Host-vb_own=1; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/);
  await s.hit({ cookie: `a=b; ${OWNER_COOKIE}=1` });
  assert.deepEqual(s.saved, []);
  assert.equal(s.c.handleOwnerLink({ originalUrl: "/", headers: {} }, response(), "my-app"), false);
});

test("a wrong, expired or borrowed signature sets nothing, and the redirect cannot leave the site", () => {
  const s = setup();
  const now = Math.floor(s.time() / 1000);
  assert.equal(isOwnerToken(SECRET, "my-app", `${now + 60}.${ownerMac(SECRET, "my-app", now + 60)}`, s.time()), true);
  for (const [sub, token] of [["other-app", `${now + 60}.${ownerMac(SECRET, "my-app", now + 60)}`], ["my-app", `${now - 1}.${ownerMac(SECRET, "my-app", now - 1)}`], ["my-app", `${now + 999}.${ownerMac(SECRET, "my-app", now + 60)}`], ["my-app", "junk"]]) {
    const res = response();
    assert.equal(s.c.handleOwnerLink({ originalUrl: `//evil.example/x?vb_own=${token}`, headers: {} }, res, sub), true);
    assert.equal(res.headers["Set-Cookie"], undefined);
    assert.equal(res.location, "/evil.example/x");
  }
  const res = response();
  s.c.handleOwnerLink({ originalUrl: "/\\evil.example?vb_own=x", headers: {} }, res, "my-app");
  assert.equal(res.location, "/evil.example");
});

// The same vector is checked in backend/test/unit/visits.test.mjs: the two sides must agree.
test("owner link signature matches the API", () => {
  assert.equal(`1800000000.${ownerMac(SECRET, "my-app", 1800000000)}`, "1800000000.8fvb4gcmfibqGkGhBO_4ncfq7sio-9v1");
});

test("a failed save is passed on and never reaches the visitor", async () => {
  const s = setup({ record: async () => ({ error: { code: "42883" } }) });
  assert.equal((await s.hit()).code, 204);
  assert.deepEqual(s.results, [{ code: "42883" }]);
  const t = setup({ record: async () => { throw new Error("down"); } });
  assert.equal((await t.hit()).code, 204);
  assert.equal(t.results.length, 1);
});

test("the beacon goes just before </body>, and its script parses", () => {
  assert.equal(injectBeacon("<body><p></p></body></html>"), `<body><p></p>${BEACON_SCRIPT}</body></html>`);
  assert.equal(injectBeacon("<p></p>"), `<p></p>${BEACON_SCRIPT}`);
  const js = BEACON_SCRIPT.replace(/^<script>|<\/script>$/g, "");
  const run = ({ framed = false, webdriver = false, state = "visible" } = {}) => {
    const sent = []; const listeners = [];
    const window = {}; window.self = window; window.top = framed ? {} : window;
    const document = { visibilityState: state, addEventListener: (_e, f) => listeners.push(f) };
    new Function("window", "document", "navigator", js)(window, document, { webdriver, sendBeacon: (p) => sent.push(p) });
    return { sent, show: () => { document.visibilityState = "visible"; listeners.forEach((f) => f()); } };
  };
  const seen = run(); seen.show();
  assert.deepEqual(seen.sent, ["/__vb/visit"]);
  assert.deepEqual(run({ framed: true }).sent, []);
  assert.deepEqual(run({ webdriver: true }).sent, []);
  const hidden = run({ state: "hidden" });
  assert.deepEqual(hidden.sent, []);
  hidden.show();
  assert.deepEqual(hidden.sent, ["/__vb/visit"]);
});

// ---- visitor analytics: page views with the browser's visitor id, and named events

function analytics(opts = {}) {
  let t = Date.parse("2026-12-01T10:00:00Z");
  const views = []; const events = []; const visitsSaved = []; const problems = [];
  const c = createVisitCounter({
    record: async (s) => { visitsSaved.push(s); return { error: null }; },
    recordView: async (s, v) => { views.push([s, v]); return { error: null }; },
    recordEvent: async (s, e) => { events.push([s, e]); return { error: null }; },
    onAnalytics: (e) => { if (e) problems.push(e); },
    secret: SECRET, now: () => t, ...opts,
  });
  const req = (headers, body) => ({ ...request(headers), body });
  return {
    c, views, events, visitsSaved, problems, forward: (ms) => { t += ms; },
    view: (body, headers = {}) => c.handleBeacon(req(headers, body), response(), "my-app", HOST),
    event: (body, headers = {}) => c.handleEvent(req(headers, body), response(), "my-app", HOST),
  };
}

const VID = "0123456789abcdef0123456789abcdef";

test("every page load is a page view with the visitor id; the 30-minute visit rule is unchanged", async () => {
  const a = analytics();
  await a.view(`v=${VID}`);
  await a.view(`v=${VID}`);
  await a.view("v=");          // storage blocked: a page view without an id
  await a.view("v=NOT-AN-ID");
  await a.view(undefined);     // a page cached before the id existed
  assert.deepEqual(a.views, [["my-app", VID], ["my-app", VID], ["my-app", null], ["my-app", null], ["my-app", null]]);
  assert.deepEqual(a.visitsSaved, ["my-app"]);
});

test("page views and events keep the visit exclusions: bots, the creator, the app, other origins", async () => {
  const a = analytics();
  for (const h of [{ "user-agent": "curl/8.4.0" }, { cookie: `${OWNER_COOKIE}=1` }, { "x-requested-with": "com.kreativekoala.vibecoder" }, { origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }]) {
    await a.view(`v=${VID}`, h);
    await a.event("e=signup", h);
  }
  assert.deepEqual([a.views, a.events, a.visitsSaved], [[], [], []]);
});

test("events: a sanitized name only, capped per address per day", async () => {
  const a = analytics();
  await a.event("e=signup_click");
  for (const bad of ["e=Bad Name", "e=", "x=signup", `e=${"a".repeat(41)}`, "e=<script>", undefined, "e=" + "a".repeat(300)]) await a.event(bad);
  assert.deepEqual(a.events, [["my-app", "signup_click"]]);
  for (let i = 0; i < 600; i++) await a.event("e=tap");
  assert.equal(a.events.length, 500);
  a.forward(24 * 60 * 60_000);
  await a.event("e=tap");
  assert.equal(a.events.length, 501);
});

test("page views are capped per address per day; a failing analytics write never touches visit counts", async () => {
  const a = analytics();
  for (let i = 0; i < 350; i++) await a.view(`v=${VID}`);
  assert.equal(a.views.length, 300);
  const broken = analytics({ recordView: async () => ({ error: { code: "PGRST202" } }) });
  await broken.view(`v=${VID}`);
  assert.equal(broken.problems.length, 1);
  assert.deepEqual(broken.visitsSaved, ["my-app"]);
});

test("the beacon keeps a random id in localStorage and exposes vibeTrack", () => {
  assert.match(BEACON_SCRIPT, /localStorage\.getItem\("__vb_vid"\)/);
  assert.match(BEACON_SCRIPT, /crypto\.getRandomValues/);
  assert.match(BEACON_SCRIPT, /window\.vibeTrack=/);
  assert.doesNotMatch(BEACON_SCRIPT, /navigator\.userAgent|document\.cookie|location\.href/);
  new Function(BEACON_SCRIPT.replace(/^<script>|<\/script>$/g, ""));
});

test("the beacon script in a page: makes one id, reuses it, sends it, and tracks events", async () => {
  const sent = []; const store = new Map(); const listeners = {};
  const win = { top: null, self: null, addEventListener: (k, f) => { listeners[k] = f; } };
  win.top = win; win.self = win;
  const env = {
    window: win, navigator: { webdriver: false, sendBeacon: (p, d) => { sent.push([p, d]); return true; } },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    crypto: { getRandomValues: (b) => { for (let i = 0; i < b.length; i++) b[i] = i * 17 % 256; return b; } },
    document: { visibilityState: "visible", addEventListener() {} }, fetch: async () => {},
  };
  const body = BEACON_SCRIPT.replace(/^<script>|<\/script>$/g, "");
  const run = () => new Function(...Object.keys(env), body)(...Object.values(env));
  run();
  const id = store.get("__vb_vid");
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepEqual(sent[0], ["/__vb/visit", `v=${id}`]);
  run();
  assert.deepEqual(sent[1], ["/__vb/visit", `v=${id}`], "the same id on the next page load");
  win.vibeTrack("Sign Up!");
  assert.deepEqual(sent[2], ["/__vb/event", "e=sign_up"]);
  win.vibe = {}; listeners.load();
  win.vibe.track("share");
  assert.deepEqual(sent[3], ["/__vb/event", "e=share"]);
});

test("form bodies are parsed strictly", () => {
  assert.equal(visitorIdOf(`v=${VID}`), VID);
  assert.equal(visitorIdOf(`v=${VID.toUpperCase()}`), null);
  assert.equal(visitorIdOf({ v: VID }), null);
  assert.equal(eventNameOf("e=ok-name_1"), "ok-name_1");
  assert.equal(eventNameOf("e=ok&e=two"), "ok");
});

// ---- share sources: ?vb_src= on links the app shares, counted only with a counted visit

test("a counted visit with a known share source adds one to that source; repeats, bots and unknown sources add nothing", async () => {
  const sources = [];
  const a = analytics({ recordSource: async (s, src) => { sources.push([s, src]); return { error: null }; } });
  await a.view(`v=${VID}&s=qr`);
  await a.view(`v=${VID}&s=qr`); // a reload within 30 minutes: a page view, not a visit, so no source either
  assert.deepEqual(sources, [["my-app", "qr"]]);
  assert.deepEqual(a.visitsSaved, ["my-app"]);
  a.forward(31 * 60_000);
  await a.view(`v=${VID}&s=whatsapp`, { "user-agent": "curl/8.4.0" }); // a bot: nothing
  await a.view(`v=${VID}&s=evil`); // not on the list: a visit without a source
  assert.deepEqual(sources, [["my-app", "qr"]]);
  assert.deepEqual(a.visitsSaved, ["my-app", "my-app"]);
});

test("a failing source write goes to the analytics alarm and never touches the visit count", async () => {
  const a = analytics({ recordSource: async () => ({ error: { code: "PGRST202" } }) });
  await a.view(`v=${VID}&s=share`);
  assert.equal(a.problems.length, 1);
  assert.deepEqual(a.visitsSaved, ["my-app"]);
});

test("share sources are a closed list", () => {
  assert.deepEqual([...VISIT_SOURCES], ["share", "qr", "whatsapp", "telegram", "copy"]);
  for (const ok of VISIT_SOURCES) assert.equal(sourceOf(`v=${VID}&s=${ok}`), ok);
  for (const bad of [`v=${VID}`, `v=${VID}&s=QR`, `v=${VID}&s=qr1`, "s=", undefined, { s: "qr" }]) assert.equal(sourceOf(bad), null);
});

test("the beacon script reads vb_src once, sends it with the visit, and takes it off the address bar", () => {
  const sent = []; const replaced = [];
  const win = { top: null, self: null, addEventListener() {} };
  win.top = win; win.self = win;
  const env = {
    window: win, navigator: { webdriver: false, sendBeacon: (p, d) => { sent.push([p, d]); return true; } },
    localStorage: { getItem: () => VID, setItem() {} }, crypto: { getRandomValues: (b) => b },
    document: { visibilityState: "visible", addEventListener() {} }, fetch: async () => {}, URLSearchParams,
    location: { search: "?a=1&vb_src=qr", pathname: "/game.html", hash: "#top" },
    history: { state: null, replaceState: (st, t, url) => replaced.push(url) },
  };
  const body = BEACON_SCRIPT.replace(/^<script>|<\/script>$/g, "");
  new Function(...Object.keys(env), body)(...Object.values(env));
  assert.deepEqual(sent, [["/__vb/visit", `v=${VID}&s=qr`]]);
  assert.deepEqual(replaced, ["/game.html?a=1#top"]);
  // a link without a source: nothing extra sent, the address is left alone
  sent.length = 0; replaced.length = 0;
  env.location = { search: "?a=1", pathname: "/", hash: "" };
  new Function(...Object.keys(env), body)(...Object.values(env));
  assert.deepEqual([sent, replaced], [[["/__vb/visit", `v=${VID}`]], []]);
  // a value that is not a plain short word is dropped (and still taken off the address)
  sent.length = 0;
  env.location = { search: "?vb_src=%3Cb%3E", pathname: "/", hash: "" };
  new Function(...Object.keys(env), body)(...Object.values(env));
  assert.deepEqual(sent, [["/__vb/visit", `v=${VID}`]]);
});
