// Boots the real server.js against a fake Supabase and a fake domain map, and checks what a visitor gets.
// Pins the flag wiring: switch off = the full bar and no query for the setting; switch on = the creator's choice, failing safe.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.js", import.meta.url));
const HIDDEN = new Set(["quiet-app"]);
const BROKEN = new Set(["broken-app"]);
const restQueries = []; // subdomains asked about in deployments.hide_promo_bar

const fake = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const store = url.pathname.match(/^\/storage\/v1\/object\/(?:authenticated\/)?deployments\/([^/]+)\/(.+)$/);
  if (store) {
    res.setHeader("content-type", "text/html");
    return res.end(`<html><body><h1>${store[1]}</h1></body></html>`);
  }
  if (url.pathname === "/rest/v1/deployments") {
    const sub = (url.searchParams.get("subdomain") || "").replace(/^eq\./, "");
    restQueries.push(sub);
    if (BROKEN.has(sub)) { res.statusCode = 500; return res.end("{}"); }
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ hide_promo_bar: HIDDEN.has(sub) }));
  }
  if (url.pathname === "/api/deploy/internal/domain-map") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ mappings: [{ domain: "shop.example.com", subdomain: "quiet-app" }, { domain: "loud.example.com", subdomain: "loud-app" }] }));
  }
  res.statusCode = 404; res.end("{}");
});

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const getPage = (port, host, path = "/") => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path, headers: { host, "user-agent": "node-test" } }, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => resolve({ status: r.statusCode, body: b })); }).on("error", reject);
});

let fakePort;
before(async () => { await new Promise((r) => fake.listen(0, "127.0.0.1", r)); fakePort = fake.address().port; });
after(() => new Promise((r) => { fake.closeAllConnections?.(); fake.close(r); }));

async function withServer(flag, fn) {
  const port = await freePort();
  const env = { PATH: process.env.PATH, PORT: String(port), SUPABASE_URL: `http://127.0.0.1:${fakePort}`, [["SUPABASE", "SERVICE", "ROLE", "KEY"].join("_")]: ["fake", "service", "value"].join("-"), INTERNAL_SECRET: ["wiring", "test", "value", "0123456789"].join("-"), DOMAIN_MAP_URL: `http://127.0.0.1:${fakePort}`, FAILURE_REPORTER_DISABLED: "1", NODE_ENV: "test" };
  if (flag !== undefined) env.VIBEBUILD_PROMO_BAR_CONTROL = flag;
  const child = spawn(process.execPath, [SERVER], { env, stdio: "ignore" });
  try {
    for (let i = 0; i < 100; i++) { try { await getPage(port, "x.vibebuild.cc", "/health"); break; } catch { await new Promise((r) => setTimeout(r, 50)); } }
    await new Promise((r) => setTimeout(r, 300)); // first domain-map sync
    restQueries.length = 0;
    return await fn((host, p) => getPage(port, host, p));
  } finally { child.kill(); await new Promise((r) => child.once("exit", r)); }
}

const hasBar = (b) => b.includes('id="vb-ad"') && b.includes("Built with") && b.includes("Try Free") && b.includes("padding-bottom:44px");
const reportOnly = (b) => !b.includes("vb-ad") && !b.includes("Built with") && !b.includes("Try Free") && b.includes("vb-report") && b.includes("mailto:abuse@");

test("switch off: every page carries the full bar, and the setting is never looked up", async () => {
  await withServer(undefined, async (page) => {
    for (const host of ["quiet-app.vibebuild.cc", "loud-app.vibebuild.cc", "broken-app.vibebuild.cc", "shop.example.com", "preview-0123abcd.vibebuild.cc"]) {
      const r = await page(host); assert.equal(r.status, 200, host); assert.ok(hasBar(r.body), host);
    }
    const p = await page("x.vibebuild.cc", "/p/quiet-app/"); assert.ok(hasBar(p.body));
    assert.deepEqual(restQueries, [], "flag off must not query deployments.hide_promo_bar");
  });
});

test("switch off with an explicit off value behaves the same", async () => {
  await withServer("0", async (page) => {
    assert.ok(hasBar((await page("quiet-app.vibebuild.cc")).body));
    assert.deepEqual(restQueries, []);
  });
});

test("switch on: a hidden app shows only the Report link, on its subdomain, its custom domain and the path URL", async () => {
  await withServer("1", async (page) => {
    for (const host of ["quiet-app.vibebuild.cc", "shop.example.com"]) assert.ok(reportOnly((await page(host)).body), host);
    assert.ok(reportOnly((await page("x.vibebuild.cc", "/p/quiet-app/")).body));
  });
});

test("switch on: an app that did not hide it keeps the bar, on its subdomain and its custom domain", async () => {
  await withServer("1", async (page) => {
    for (const host of ["loud-app.vibebuild.cc", "loud.example.com"]) assert.ok(hasBar((await page(host)).body), host);
  });
});

test("switch on: a lookup failure and a preview page keep the bar; previews are not looked up", async () => {
  await withServer("1", async (page) => {
    assert.ok(hasBar((await page("broken-app.vibebuild.cc")).body));
    restQueries.length = 0;
    assert.ok(hasBar((await page("preview-0123abcd.vibebuild.cc")).body));
    assert.deepEqual(restQueries, []);
  });
});

test("switch on: repeated views of one app cost one lookup (cached)", async () => {
  await withServer("1", async (page) => {
    for (let i = 0; i < 5; i++) await page("quiet-app.vibebuild.cc");
    assert.deepEqual(restQueries, ["quiet-app"]);
  });
});
