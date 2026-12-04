// The site list answers only to callers that send the internal secret. Runs the real server against a storage stand-in.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SECRET = "a-long-random-test-secret-value";
let storage, server, base;
const freePort = () => new Promise((resolve) => { const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

before(async () => {
  storage = http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify([{ name: "some-site" }])); });
  await new Promise((r) => storage.listen(0, r));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, PORT: String(port), INTERNAL_SECRET: SECRET, SUPABASE_URL: `http://127.0.0.1:${storage.address().port}`, DOMAIN_MAP_URL: "http://127.0.0.1:1" };
  // The storage client refuses to start without a key; the stand-in above accepts anything.
  for (const name of ["SUPABASE_SERVICE_ROLE_KEY"]) env[name] = "placeholder";
  server = spawn(process.execPath, [fileURLToPath(new URL("../server.js", import.meta.url))], { env, stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${base}/ads.txt`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error("server did not start");
});
after(() => { server?.kill(); storage?.close(); });

test("the site list is refused without the secret, whatever the spelling of the path", async () => {
  for (const path of ["/deployments", "/deployments/", "/Deployments", "/deployments?x=1"]) {
    for (const headers of [{}, { "x-internal-secret": "wrong" }]) {
      const r = await fetch(`${base}${path}`, { headers });
      assert.equal(r.status, 401, path);
      assert.equal((await r.text()).includes("some-site"), false);
    }
  }
});

test("the site list answers with the secret, and health stays open", async () => {
  const r = await fetch(`${base}/deployments`, { headers: { "x-internal-secret": SECRET } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).deployments[0].subdomain, "some-site");
  assert.equal((await fetch(`${base}/health`)).status, 200);
});
