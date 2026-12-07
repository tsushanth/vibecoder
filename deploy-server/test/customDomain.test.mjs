// What a visitor to a connected custom domain gets: the right app, the "Built with" bar, the app id, and a counted visit.
// The page is composed with the same modules server.js uses (hostRouting, promoBar, appId, visits); the storage is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { siteFor, subdomainFromHost } from "../hostRouting.js";
import { promoScript } from "../promoBar.js";
import { injectAppId } from "../appId.js";
import { BEACON_PATH, createVisitCounter, injectBeacon } from "../visits.js";

const BASE = "vibebuild.cc";
const CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const PAGE = "<html><body><h1>Hi</h1></body></html>";

function app() {
  const domainMap = new Map([["www.shop.example", "shop-app"]]);
  const saved = [];
  const visits = createVisitCounter({ record: async (s) => { saved.push(s); return { error: null }; }, secret: "s" });
  const a = express();
  a.post(BEACON_PATH, (req, res) => {
    const site = siteFor(req.headers, domainMap, BASE);
    visits.handleBeacon(req, res, site.subdomain, site.host);
  });
  a.get("*", (req, res) => {
    const site = siteFor(req.headers, domainMap, BASE);
    if (!site.subdomain) return res.status(404).send("not found");
    let html = PAGE.replace("</body>", promoScript(site.subdomain) + "</body>");
    if (site.custom) html = injectAppId(html, site.subdomain);
    res.send(injectBeacon(html));
  });
  return { a, saved, domainMap };
}

async function withServer(fn) {
  const ctx = app();
  const server = http.createServer(ctx.a);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  // Host is set explicitly: that is what Fly delivers for a custom hostname.
  const call = (method, path, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject); req.end();
  });
  try { await fn({ ...ctx, call }); } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

test("host routing: custom hostname wins, then the platform subdomain, else nothing", () => {
  const map = new Map([["www.shop.example", "shop-app"]]);
  assert.deepEqual(siteFor({ host: "www.shop.example" }, map, BASE), { rawHost: "www.shop.example", host: "www.shop.example", subdomain: "shop-app", custom: true });
  assert.equal(siteFor({ host: "WWW.Shop.Example:443" }, map, BASE).subdomain, "shop-app");
  assert.equal(siteFor({ host: "other.vibebuild.cc" }, map, BASE).subdomain, "other");
  assert.equal(siteFor({ host: "other.vibebuild.cc" }, map, BASE).custom, false);
  assert.equal(siteFor({ host: "unmapped.example" }, map, BASE).subdomain, null);
  assert.equal(siteFor({ host: "vibebuild.cc" }, map, BASE).subdomain, null);
  // the forwarded host (older Cloudflare Worker route) is preferred when present
  assert.equal(siteFor({ host: "proxy.internal", "x-forwarded-host": "www.shop.example" }, map, BASE).subdomain, "shop-app");
  assert.equal(subdomainFromHost("a.b.vibebuild.cc", BASE), null);
});

test("a custom domain page carries the Built-with bar (campaign = the app), the preset app id and the visit script", async () => {
  await withServer(async ({ call }) => {
    const r = await call("GET", "/", { host: "www.shop.example" });
    assert.equal(r.status, 200);
    assert.match(r.body, /Built with <a href="https:\/\/vibebuild\.cc\/\?utm_source=builtwith&utm_medium=app_banner&utm_campaign=shop-app"/);
    assert.match(r.body, /window\.VIBE_APP_ID="shop-app"/);
    assert.ok(r.body.includes(`"${BEACON_PATH}"`), "beacon script present");
    assert.ok(r.body.indexOf("vb-ad") < r.body.lastIndexOf("</body>"));
  });
});

test("an unmapped hostname is not served as someone's app", async () => {
  await withServer(async ({ call }) => {
    assert.equal((await call("GET", "/", { host: "www.unmapped.example" })).status, 404);
  });
});

test("the visit beacon on a custom domain is counted for the app behind it", async () => {
  await withServer(async ({ call, saved }) => {
    const h = { host: "www.shop.example", origin: "https://www.shop.example", "sec-fetch-site": "same-origin", "user-agent": CHROME, "fly-client-ip": "203.0.113.9" };
    assert.equal((await call("POST", BEACON_PATH, h)).status, 204);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(saved, ["shop-app"]);
    // same visitor again: not a second visit
    await call("POST", BEACON_PATH, h);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(saved.length, 1);
  });
});

test("a beacon whose origin is not the custom domain is not counted (answers 204 anyway)", async () => {
  await withServer(async ({ call, saved }) => {
    const h = { host: "www.shop.example", origin: "https://evil.example", "sec-fetch-site": "cross-site", "user-agent": CHROME, "fly-client-ip": "203.0.113.10" };
    assert.equal((await call("POST", BEACON_PATH, h)).status, 204);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(saved, []);
  });
});

test("through the older forwarding route the visitor address comes from the proxy, not the proxy itself", async () => {
  await withServer(async ({ call, saved }) => {
    const mk = (ip) => ({ host: "proxy.internal", "x-forwarded-host": "www.shop.example", origin: "https://www.shop.example", "sec-fetch-site": "same-origin", "user-agent": CHROME, "cf-connecting-ip": ip });
    await call("POST", BEACON_PATH, mk("198.51.100.1"));
    await call("POST", BEACON_PATH, mk("198.51.100.2"));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(saved.length, 2, "two different visitors behind one proxy are two visits");
  });
});

test("a domain removed from the map stops being served on the next sync", async () => {
  await withServer(async ({ call, domainMap }) => {
    assert.equal((await call("GET", "/", { host: "www.shop.example" })).status, 200);
    domainMap.delete("www.shop.example");
    assert.equal((await call("GET", "/", { host: "www.shop.example" })).status, 404);
  });
});
