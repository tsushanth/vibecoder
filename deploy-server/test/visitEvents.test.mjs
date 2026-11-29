import { test } from "node:test";
import assert from "node:assert/strict";
import { BEACON_SCRIPT, BEACON_SCRIPT_V2, OWNER_COOKIE, createVisitCounter, injectBeacon, referrerKind } from "../visits.js";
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
  return { c, saved, events, hit, forward: (ms) => { t += ms; } };
}

test("a counted visit also reports an event: not the owner, with the coarse referrer from the beacon", async () => {
  const s = setup();
  await s.hit({}, "/__vb/visit?r=messaging");
  assert.deepEqual(s.saved, ["my-app"]);
  assert.deepEqual(s.events, [{ subdomain: "my-app", isOwner: false, referrerKind: "messaging" }]);
});

test("the creator's own browser is still not counted, but is reported as an owner visit (once per 30 minutes)", async () => {
  const s = setup();
  await s.hit({ cookie: `${OWNER_COOKIE}=1` });
  await s.hit({ cookie: `${OWNER_COOKIE}=1` });
  assert.deepEqual(s.saved, []);
  assert.deepEqual(s.events, [{ subdomain: "my-app", isOwner: true, referrerKind: "none" }]);
  s.forward(31 * 60_000);
  await s.hit({ cookie: `${OWNER_COOKIE}=1` });
  assert.equal(s.events.length, 2);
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
  await s.hit({ cookie: `${OWNER_COOKIE}=1` });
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
