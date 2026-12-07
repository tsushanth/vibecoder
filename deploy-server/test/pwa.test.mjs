import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { ICON_PATHS, INSTALLED_PATH, MANIFEST_PATH, buildManifest, hasOwnManifest, injectPwa, mountPwa, pwaEnabledFor, themeColorOf, titleOf } from "../pwa.js";
import { png } from "../pwa/makeIcons.mjs";
import fs from "node:fs";

test("switch: off by default, 'on' for all, a list for named apps; previews and bad names never", () => {
  assert.equal(pwaEnabledFor("my-app", {}), false);
  assert.equal(pwaEnabledFor("my-app", { PWA_INSTALL: "off" }), false);
  assert.equal(pwaEnabledFor("my-app", { PWA_INSTALL: "on" }), true);
  assert.equal(pwaEnabledFor("my-app", { PWA_INSTALL: "other, my-app" }), true);
  assert.equal(pwaEnabledFor("my-app", { PWA_INSTALL: "other" }), false);
  assert.equal(pwaEnabledFor("prev-0123abcd", { PWA_INSTALL: "on" }), false);
  assert.equal(pwaEnabledFor("preview-0123abcd-012", { PWA_INSTALL: "on" }), false);
  assert.equal(pwaEnabledFor("Bad_Name", { PWA_INSTALL: "on" }), false);
  assert.equal(pwaEnabledFor(undefined, { PWA_INSTALL: "on" }), false);
});

test("title and colour come out as plain text, bounded, and the manifest is built through JSON", () => {
  assert.equal(titleOf("<html><head><title>  Cat &amp; Dog\n Tracker </title></head>"), "Cat & Dog Tracker");
  assert.equal(titleOf("<title><b>x</b>‮ evil</title>"), "x evil");
  assert.equal(titleOf("no title"), "");
  assert.equal(themeColorOf('<meta name="theme-color" content="#7c3aed">'), "#7c3aed");
  assert.equal(themeColorOf('<meta name="theme-color" content="red;}</style>">'), null);
  const m = buildManifest({ subdomain: "my-app", html: `<title>${"x".repeat(100)}"</script></title>` });
  assert.ok(m.name.length <= 45); assert.ok(m.short_name.length <= 12); assert.ok(!m.short_name.includes("…"));
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(m)));
  assert.equal(buildManifest({ subdomain: "my-app", html: "" }).name, "my-app");
  assert.deepEqual(m.icons.map((i) => i.sizes), ["192x192", "512x512"]);
  assert.equal(m.display, "standalone"); assert.equal(m.start_url, "/"); assert.equal(m.scope, "/");
});

test("injection: one manifest link and one install signal; nothing for an app with its own manifest", () => {
  const page = "<html><head><title>T</title></head><body><p>hi</p></body></html>";
  const out = injectPwa(page);
  assert.equal((out.match(/rel="manifest"/g) || []).length, 1);
  assert.ok(out.includes(`href="${MANIFEST_PATH}"`));
  assert.ok(out.indexOf("rel=\"manifest\"") < out.indexOf("<title>"));
  assert.ok(out.includes("appinstalled"));
  assert.ok(!/serviceWorker|navigator\.serviceWorker/.test(out));
  for (const own of ['<link rel="manifest" href="/m.json">', "<link href=/m.json rel=manifest>", "<link rel='manifest' href='x'>", '<LINK REL="MANIFEST" href="x">']) {
    assert.equal(hasOwnManifest(`<head>${own}</head>`), true, own);
    const p = `<html><head>${own}</head><body></body></html>`;
    assert.equal(injectPwa(p), p);
  }
  assert.equal(hasOwnManifest('<link rel="stylesheet" href="manifest.css">'), false);
  assert.ok(injectPwa("<p>no head</p>").startsWith("<link rel=\"manifest\""));
});

test("icons: committed files are valid PNGs of the right size and match the generator", () => {
  for (const n of [192, 512]) {
    const file = fs.readFileSync(new URL(`../pwa/icon-${n}.png`, import.meta.url));
    assert.equal(file.subarray(1, 4).toString(), "PNG");
    assert.equal(file.readUInt32BE(16), n); assert.equal(file.readUInt32BE(20), n);
    assert.ok(file.equals(png(n)), `icon-${n}.png differs from node pwa/makeIcons.mjs`);
  }
});

async function withServer(env, fn) {
  const events = [];
  const app = express();
  mountPwa(app, {
    siteFor: (req) => { const host = String(req.headers.host || "").split(":")[0]; return { subdomain: host.endsWith(".test") ? host.slice(0, -5) : null, host }; },
    readIndex: async (s) => (s === "my-app" ? "<head><title>My App</title></head>" : null),
    record: async () => { events.push("pwa_installed"); },
    env,
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const call = (method, path, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, method, path, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject); req.end();
  });
  try { await fn({ call, events }); } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

test("routes: switch off -> manifest, icons and the install signal all answer 404 and record nothing", async () => {
  await withServer({}, async ({ call, events }) => {
    for (const p of [MANIFEST_PATH, ICON_PATHS[192], ICON_PATHS[512]]) assert.equal((await call("GET", p, { host: "my-app.test" })).status, 404, p);
    assert.equal((await call("POST", INSTALLED_PATH, { host: "my-app.test", origin: "http://my-app.test" })).status, 204);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(events, []);
  });
});

test("routes: switch on -> a valid manifest from the app's title, PNG icons, and a counted install", async () => {
  await withServer({ PWA_INSTALL: "my-app" }, async ({ call, events }) => {
    const m = await call("GET", MANIFEST_PATH, { host: "my-app.test" });
    assert.equal(m.status, 200);
    assert.match(m.headers["content-type"], /^application\/manifest\+json/);
    assert.equal(JSON.parse(m.body.toString()).name, "My App");
    assert.equal((await call("GET", MANIFEST_PATH, { host: "other.test" })).status, 404, "an app that is not enabled");
    assert.equal((await call("GET", MANIFEST_PATH, { host: "example.org" })).status, 404, "no app behind the host");
    const icon = await call("GET", ICON_PATHS[512], { host: "my-app.test" });
    assert.equal(icon.status, 200); assert.equal(icon.headers["content-type"], "image/png"); assert.equal(icon.body.readUInt32BE(16), 512);
    // Only the app's own page may report an install.
    assert.equal((await call("POST", INSTALLED_PATH, { host: "my-app.test" })).status, 204);
    assert.equal((await call("POST", INSTALLED_PATH, { host: "my-app.test", origin: "https://evil.example" })).status, 204);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(events, []);
    for (let i = 0; i < 6; i++) await call("POST", INSTALLED_PATH, { host: "my-app.test", origin: "http://my-app.test" });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(events, ["pwa_installed", "pwa_installed", "pwa_installed"], "at most three a minute per app");
  });
});
