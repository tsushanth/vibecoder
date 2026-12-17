import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import express from "express";
import { DEFAULT_ROBOTS, canonicalHostFor, canonicalUrl, hasOwnCanonical, injectCanonical, isInternalPath, isPreviewName, noindexInternal, primaryDomains, unknownInternal } from "../seo.js";
import { INSTALLED_PATH, MANIFEST_PATH, mountPwa } from "../pwa.js";
import { BEACON_PATH, EVENT_PATH } from "../visits.js";

test("internal paths: /__vb/*, /p/<app>/*, /health, /deployments; never an app's own page", () => {
  for (const p of ["/__vb", "/__vb/pwa-installed", "/__vb/app.webmanifest", "/__vb/icon-192.png", BEACON_PATH, EVENT_PATH, "/__VB/x",
    "/p/my-app/", "/p/my-app/index.html", "/health", "/deployments"]) assert.equal(isInternalPath(p), true, p);
  for (const p of ["/", "/index.html", "/about", "/p", "/products/1", "/__vbx", "/deploy", "/cleanup", "/healthy", undefined]) assert.equal(isInternalPath(p), false, String(p));
});

test("canonical: own address, no query, /index.html -> /, refuses a host that is not a plain hostname", () => {
  assert.equal(canonicalUrl("my-app.vibebuild.cc", "/"), "https://my-app.vibebuild.cc/");
  assert.equal(canonicalUrl("my-app.vibebuild.cc", "/index.html"), "https://my-app.vibebuild.cc/");
  assert.equal(canonicalUrl("my-app.vibebuild.cc", "/about"), "https://my-app.vibebuild.cc/about");
  assert.equal(canonicalUrl("shop.example.com", "/a/../b"), "https://shop.example.com/b");
  assert.equal(canonicalUrl("my-app.vibebuild.cc", '/x"><script>'), "https://my-app.vibebuild.cc/x%22%3E%3Cscript%3E");
  assert.equal(canonicalUrl("my-app.vibebuild.cc", "//evil.com/x"), null, "never another site");
  for (const h of [null, "", "localhost", "evil.com/x", "a.b:443", 'a.b"x', "x@evil.com"]) assert.equal(canonicalUrl(h, "/"), null, String(h));
});

test("injection: one canonical after <head>, escaped; the app's own canonical is never replaced", () => {
  const out = injectCanonical("<html><head><title>T</title></head><body></body></html>", "https://a.vibebuild.cc/");
  assert.equal(out, '<html><head><link rel="canonical" href="https://a.vibebuild.cc/"><title>T</title></head><body></body></html>');
  const own = '<head><link href="https://mine.example/" rel="canonical"></head>';
  assert.ok(hasOwnCanonical(own)); assert.equal(injectCanonical(own, "https://a.vibebuild.cc/"), own);
  assert.ok(hasOwnCanonical("<head><LINK REL=canonical href=/x></head>"));
  assert.equal(injectCanonical("<p>hi</p>", "https://a.vibebuild.cc/"), '<link rel="canonical" href="https://a.vibebuild.cc/"><p>hi</p>');
  assert.equal(injectCanonical("<head></head>", null), "<head></head>");
  assert.ok(injectCanonical("<head></head>", 'https://a.b/"x').includes('href="https://a.b/&quot;x"'));
});

// The same middleware order as server.js: noindex first, the real /__vb/ routes, the /__vb/ catch, then the app's page fallback.
async function withServer(fn) {
  const app = express();
  app.use(noindexInternal);
  app.get("/health", (_req, res) => res.json({ ok: true }));
  mountPwa(app, { siteFor: () => ({ subdomain: "my-app", host: "my-app.test" }), readIndex: async () => "", record: async () => {}, env: { PWA_INSTALL: "on" } });
  app.post(BEACON_PATH, (_req, res) => res.status(204).end());
  app.all(["/__vb", "/__vb/*"], unknownInternal);
  app.get("*", (_req, res) => res.type("html").send("<html><head></head><body>app</body></html>"));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const call = (method, path) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, method, path, headers: { host: "my-app.test" } }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject); req.end();
  });
  try { await fn(call); } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

test("routes: every /__vb/ answer is noindex; a GET of the install signal is 404, not the app's page", async () => {
  await withServer(async (call) => {
    const got = await call("GET", INSTALLED_PATH); // the URL Search Console reported
    assert.equal(got.status, 404); assert.equal(got.headers["x-robots-tag"], "noindex"); assert.ok(!got.body.includes("app"));
    for (const [m, p, status] of [["POST", INSTALLED_PATH, 204], ["GET", MANIFEST_PATH, 200], ["POST", BEACON_PATH, 204], ["GET", "/__vb/nope", 404], ["GET", "/__vb", 404], ["GET", "/health", 200]]) {
      const r = await call(m, p);
      assert.equal(r.status, status, `${m} ${p}`); assert.equal(r.headers["x-robots-tag"], "noindex", `${m} ${p}`);
    }
    for (const p of ["/", "/?ref=abc", "/about"]) {
      const r = await call("GET", p);
      assert.equal(r.status, 200); assert.equal(r.headers["x-robots-tag"], undefined, p); assert.ok(r.body.includes("app"));
    }
  });
});

test("server.js wiring: noindex middleware before every route, /__vb catch before the fallback, canonical for both address kinds", () => {
  const src = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const at = (s) => { const i = src.indexOf(s); assert.notEqual(i, -1, s); return i; };
  assert.ok(at("app.use(noindexInternal);") < at('app.get("/ads.txt"'));
  assert.ok(at("mountPwa(app,") < at('app.all(["/__vb", "/__vb/*"], unknownInternal);'));
  assert.ok(at("app.post(EVENT_PATH") < at('app.all(["/__vb", "/__vb/*"], unknownInternal);'));
  assert.ok(at('app.all(["/__vb", "/__vb/*"], unknownInternal);') < at('app.get("*"'));
  assert.ok(src.includes("installable: true, canonicalHost: canonicalHostFor(customSubdomain, primaryDomain, BASE_DOMAIN) }"), "custom domain");
  assert.ok(src.includes("installable: true, canonicalHost: canonicalHostFor(subdomain, primaryDomain, BASE_DOMAIN) }"), "vibebuild.cc address");
  assert.ok(src.includes("primaryDomain = primaryDomains(domainMap);"), "rebuilt on every domain map sync");
  assert.equal((src.match(/injectCanonical\(/g) || []).length, 2, "served page and nested fallback page");
});

test("previews are drafts: prev-* and preview-* only", () => {
  for (const n of ["prev-4079ff9f", "preview-3b42c5e8-8c7"]) assert.equal(isPreviewName(n), true, n);
  for (const n of ["my-app", "previewer", "prevent-x", "insha-the-application-s-task-i", null, undefined]) assert.equal(isPreviewName(n), false, String(n));
});

test("custom domain: the app's pages are canonical to it from every address; one fixed choice among several", () => {
  const map = new Map([["www.shop.example", "shop"], ["shop.example", "shop"], ["blog.example.org", "blog"], ["b.example", "multi"], ["a.example", "multi"], ["www.only.example", "only"]]);
  const p = primaryDomains(map);
  assert.equal(p.get("shop"), "shop.example", "apex over www");
  assert.equal(p.get("blog"), "blog.example.org");
  assert.equal(p.get("multi"), "a.example", "same length: alphabetical");
  assert.equal(p.get("only"), "www.only.example");
  assert.equal(canonicalHostFor("shop", p, "vibebuild.cc"), "shop.example");
  assert.equal(canonicalHostFor("plain", p, "vibebuild.cc"), "plain.vibebuild.cc");
  assert.equal(canonicalUrl(canonicalHostFor("shop", p, "vibebuild.cc"), "/about"), "https://shop.example/about");
  assert.equal(primaryDomains(new Map([["b.example", "x"], ["a.example", "x"]])).get("x"), primaryDomains(new Map([["a.example", "x"], ["b.example", "x"]])).get("x"), "order does not matter");
});

test("robots.txt: a default that allows everything (no Disallow, so /__vb/ noindex stays visible); served before any index.html fallback", () => {
  assert.equal(DEFAULT_ROBOTS, "User-agent: *\nAllow: /\n");
  assert.ok(!/disallow/i.test(DEFAULT_ROBOTS));
  const src = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const at = (s) => { const i = src.indexOf(s); assert.notEqual(i, -1, s); return i; };
  assert.ok(at('if (normalized === "robots.txt")') < at("const tryPaths = ["), "before the paths that end in index.html");
  assert.ok(at('if (normalized === "robots.txt")') < at("findNestedIndexHtml(subdomain);"));
  assert.ok(src.includes("DEFAULT_ROBOTS);"));
  assert.ok(at('if (isPreviewName(customSubdomain || subdomainFromHost(rawHost))) res.setHeader("X-Robots-Tag", NOINDEX);') < at("if (customSubdomain) {"));
});
