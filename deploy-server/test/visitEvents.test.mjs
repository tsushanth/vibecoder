import { test } from "node:test";
import assert from "node:assert/strict";
import { BEACON_SCRIPT, BEACON_SCRIPT_V2, OWNER_COOKIE, createVisitCounter, injectBeacon, referrerKind, ownerCookieValue } from "../visits.js";
import { createVisitEventWriter, visitEventRow } from "../visitEvents.js";

const CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const HOST = "my-app.vibebuild.cc";
const request = (headers = {}, url = "/__vb/visit") => ({ originalUrl: url, headers: { host: HOST, origin: `https://${HOST}`, "sec-fetch-site": "same-origin", "user-agent": CHROME, "fly-client-ip": "203.0.113.7", ...headers }, socket: {} });
const response = () => { const r = { code: 0, setHeader() {}, status(c) { r.code = c; return r; }, end() {} }; return r; };

function setup(opts = {}) {
  let t = Date.parse("2026-12-01T10:00:00Z");
  const saved = []; const events = [];
  const c = createVisitCounter({ record: async (s) => { saved.push(s); return { error: null }; }, secret: "s", onEvent: (e) => events.push(e), now: () => t, ...opts });
  const hit = async (headers, url) => c.handleBeacon(request(headers, url), response(), "my-app", HOST);
  return { c, saved, events, hit, now: () => t, forward: (ms) => { t += ms; } };
}

test("a counted visit also reports an event: not the owner, with the coarse referrer from the beacon", async () => {
  const s = setup();
  await s.hit({}, "/__vb/visit?r=messaging");
  assert.deepEqual(s.saved, ["my-app"]);
  assert.deepEqual(s.events, [{ subdomain: "my-app", isOwner: false, referrerKind: "messaging" }]);
});

const signedCookie = (s, secret = "s", sub = "my-app") => `${OWNER_COOKIE}=${ownerCookieValue(secret, sub, s.now())}`;

test("the creator's own browser (a signed cookie) is not counted, and is reported as an owner visit once per 30 minutes", async () => {
  const s = setup();
  const cookie = signedCookie(s);
  await s.hit({ cookie });
  await s.hit({ cookie });
  assert.deepEqual(s.saved, []);
  assert.deepEqual(s.events, [{ subdomain: "my-app", isOwner: true, referrerKind: "none" }]);
  s.forward(31 * 60_000);
  await s.hit({ cookie: signedCookie(s) });
  assert.equal(s.events.length, 2);
});

test("a forged or old cookie never produces an owner event: the literal =1 stays silent, a wrong signature is just a visitor, an expired one too", async () => {
  const s = setup();
  await s.hit({ cookie: `${OWNER_COOKIE}=1` });
  assert.deepEqual([s.saved.length, s.events.length], [0, 0], "the old cookie still hides the visit from the count, and says nothing");
  await s.hit({ cookie: signedCookie(s, "another-secret"), "fly-client-ip": "203.0.113.20" });
  await s.hit({ cookie: signedCookie(s, "s", "other-app"), "fly-client-ip": "203.0.113.21" });
  await s.hit({ cookie: `${OWNER_COOKIE}=${Math.floor(s.now() / 1000) - 5}.${"A".repeat(32)}`, "fly-client-ip": "203.0.113.22" });
  assert.deepEqual(s.events.map((e) => e.isOwner), [false, false, false]);
  assert.equal(s.saved.length, 3);
  const expired = signedCookie(s);
  s.forward(366 * 24 * 3600_000);
  await s.hit({ cookie: expired, "fly-client-ip": "203.0.113.23" });
  assert.equal(s.events.at(-1).isOwner, false, "a cookie older than a year no longer counts");
});

test("owner beacons have their own daily quota: they do not use up the one visitors from the same address share", async () => {
  const s = setup();
  for (let i = 0; i < 100; i++) await s.hit({ cookie: signedCookie(s), "user-agent": `${CHROME} owner${i}` });
  assert.equal(s.events.filter((e) => e.isOwner).length, 30);
  for (let i = 0; i < 40; i++) await s.hit({ "user-agent": `${CHROME} visitor${i}` });
  assert.equal(s.saved.length, 30, "all 30 visitor visits from the same address still count");
});

test("one address cannot write more than 30 events a day to one app, owner cookie or not", async () => {
  const s = setup();
  for (let i = 0; i < 200; i++) await s.hit({ cookie: signedCookie(s), "user-agent": `${CHROME} v${i}` });
  assert.equal(s.events.length, 30);
  const t = setup();
  for (let i = 0; i < 200; i++) await t.hit({ cookie: `${OWNER_COOKIE}=1`, "user-agent": `${CHROME} v${i}` });
  assert.equal(t.events.length, 0);
});

test("bots, the app, other origins, repeats and the per-address cap report no event", async () => {
  const s = setup();
  await s.hit({ "user-agent": "curl/8.4.0" });
  await s.hit({ "user-agent": `${CHROME} VibeBuildApp` });
  await s.hit({ origin: "https://evil.example" });
  await s.hit({});
  await s.hit({});
  assert.equal(s.events.length, 1);
  assert.equal(s.saved.length, 1);
});

test("an unknown or hostile referrer value becomes none; a failing event hook never reaches the visitor or the count", async () => {
  const s = setup();
  await s.hit({}, "/__vb/visit?r=https://evil.example/x");
  assert.equal(s.events[0].referrerKind, "none");
  const t = setup({ onEvent: () => { throw new Error("down"); } });
  assert.equal((await t.hit({})), undefined);
  assert.deepEqual(t.saved, ["my-app"]);
});

test("without an event hook the counter behaves exactly as before (owner visits stay silent)", async () => {
  const s = setup({ onEvent: undefined });
  await s.hit({ cookie: signedCookie(s) });
  await s.hit({});
  assert.deepEqual(s.saved, ["my-app"]);
});

test("referrerKind: only the host is looked at, and only into a closed list", () => {
  const me = "my-app.vibebuild.cc";
  const cases = [["", "none"], ["https://my-app.vibebuild.cc/a", "self"], ["https://www.google.com/search?q=secret", "search"], ["https://duckduckgo.com/", "search"],
    ["https://l.facebook.com/l.php?u=1", "social"], ["https://t.co/abc", "social"], ["https://www.reddit.com/r/x", "social"], ["https://web.whatsapp.com/", "messaging"],
    ["https://t.me/x", "messaging"], ["https://news.example.org/story", "other"], ["not a url", "none"], ["https://evilgoogle.com.attacker.test/", "other"], ["https://notgoogle.com/", "other"]];
  for (const [ref, want] of cases) assert.equal(referrerKind(ref, me), want, ref);
});

test("the plain beacon is untouched; the second beacon adds only the referrer class and parses", () => {
  assert.equal(injectBeacon("<body></body>"), `<body>${BEACON_SCRIPT}</body>`);
  assert.equal(injectBeacon("<body></body>", BEACON_SCRIPT_V2), `<body>${BEACON_SCRIPT_V2}</body>`);
  const js = BEACON_SCRIPT_V2.replace(/^<script>|<\/script>$/g, "");
  const run = (referrer, host = "my-app.vibebuild.cc") => {
    const sent = [];
    const window = { location: { hostname: host } }; window.self = window; window.top = window;
    const document = { visibilityState: "visible", referrer, addEventListener() {} };
    new Function("window", "document", "navigator", js)(window, document, { webdriver: false, sendBeacon: (p) => sent.push(p) });
    return sent;
  };
  assert.deepEqual(run(""), ["/__vb/visit?r=none"]);
  assert.deepEqual(run("https://www.google.com/search?q=x"), ["/__vb/visit?r=search"]);
  assert.deepEqual(run("https://t.me/someone"), ["/__vb/visit?r=messaging"]);
  assert.deepEqual(run("https://my-app.vibebuild.cc/other"), ["/__vb/visit?r=self"]);
  assert.deepEqual(run("https://example.org/x"), ["/__vb/visit?r=other"]);
  assert.deepEqual(run("https://notgoogle.com/x"), ["/__vb/visit?r=other"]);
  assert.deepEqual(run("https://l.facebook.com/x"), ["/__vb/visit?r=social"]);
  assert.deepEqual(run("https://xfacebookycom.attacker.test/x"), ["/__vb/visit?r=other"]);
});

test("visitEventRow: an owner visit names the creator, a visitor event never does; props are ids, a bool and a closed list", () => {
  const dep = { project_id: "0a1b2c3d-1111-2222-3333-444455556666", user_id: "11111111-2222-3333-4444-555555555555" };
  assert.deepEqual(visitEventRow(dep, { isOwner: false, referrerKind: "search" }), { user_id: null, anon_id: null, event: "app_visit", props: { project_id: dep.project_id, is_owner: false, referrer_kind: "search", source: "web" } });
  assert.equal(visitEventRow(dep, { isOwner: true, referrerKind: "none" }).user_id, dep.user_id);
  assert.equal(visitEventRow({ project_id: "my-secret-app", user_id: "u" }, { isOwner: false, referrerKind: "none" }), null);
  assert.equal(visitEventRow(null, { isOwner: false, referrerKind: "none" }), null);
  assert.equal(visitEventRow(dep, { isOwner: false, referrerKind: "jane@example.com" }).props.referrer_kind, "none");
});

function fakeDb({ dep = { project_id: "0a1b2c3d-1111-2222-3333-444455556666", user_id: "11111111-2222-3333-4444-555555555555" }, insertError = null, lookupThrows = false } = {}) {
  const log = { lookups: 0, inserts: [] };
  return { log, from: (table) => table === "deployments"
    ? { select: () => ({ eq: () => ({ eq: () => ({ order: () => ({ limit: async () => { log.lookups++; if (lookupThrows) throw new Error("down"); return { data: dep ? [dep] : [], error: null }; } }) }) }) }) }
    : { insert: async (row) => { log.inserts.push({ table, row }); return { error: insertError }; } } };
}

test("the writer looks the app up once, writes app_visit rows, and is silent when the flag is off", async () => {
  const db = fakeDb();
  const w = createVisitEventWriter({ client: db, enabled: () => true });
  await w.write({ subdomain: "my-app", isOwner: false, referrerKind: "social" });
  await w.write({ subdomain: "my-app", isOwner: true, referrerKind: "none" });
  assert.equal(db.log.lookups, 1);
  assert.deepEqual(db.log.inserts.map((i) => [i.table, i.row.event, i.row.props.is_owner]), [["app_events", "app_visit", false], ["app_events", "app_visit", true]]);
  const off = fakeDb();
  await createVisitEventWriter({ client: off, enabled: () => false }).write({ subdomain: "my-app", isOwner: false, referrerKind: "none" });
  assert.deepEqual([off.log.lookups, off.log.inserts.length], [0, 0]);
});

test("the writer never throws: unknown app, lookup error, insert error, missing table (backs off)", async () => {
  await createVisitEventWriter({ client: fakeDb({ dep: null }), enabled: () => true }).write({ subdomain: "x", isOwner: false, referrerKind: "none" });
  await createVisitEventWriter({ client: fakeDb({ lookupThrows: true }), enabled: () => true }).write({ subdomain: "x", isOwner: false, referrerKind: "none" });
  const db = fakeDb({ insertError: { code: "42P01" } });
  const w = createVisitEventWriter({ client: db, enabled: () => true, now: () => 1000 });
  await w.write({ subdomain: "my-app", isOwner: false, referrerKind: "none" });
  await w.write({ subdomain: "my-app", isOwner: false, referrerKind: "none" });
  assert.equal(db.log.inserts.length, 1, "second write skipped during the back-off");
});

test("a hung database cannot hold the writer's slots: each write gives up after the timeout and frees its slot", async () => {
  const never = new Promise(() => {});
  const hung = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ order: () => ({ limit: () => never }) }) }) }), insert: () => never }) };
  const w = createVisitEventWriter({ client: hung, enabled: () => true, maxInFlight: 2, timeoutMs: 20 });
  const started = Date.now();
  await Promise.all(Array.from({ length: 6 }, () => w.write({ subdomain: "my-app", isOwner: false, referrerKind: "none" })));
  assert.ok(Date.now() - started < 1000, "returned without waiting for the database");
  // after the timeouts the slots are free again: a healthy database is used at once
  const db = fakeDb();
  const healthy = createVisitEventWriter({ client: db, enabled: () => true, maxInFlight: 2, timeoutMs: 20 });
  await healthy.write({ subdomain: "my-app", isOwner: false, referrerKind: "none" });
  assert.equal(db.log.inserts.length, 1);
  // a slow insert (lookup fine) times out too, and the slot is released
  const slowInsert = { from: (t) => (t === "deployments" ? fakeDb().from(t) : { insert: () => never }) };
  const s = createVisitEventWriter({ client: slowInsert, enabled: () => true, maxInFlight: 1, timeoutMs: 20 });
  await s.write({ subdomain: "my-app", isOwner: false, referrerKind: "none" });
  await s.write({ subdomain: "my-app", isOwner: false, referrerKind: "none" });
});
