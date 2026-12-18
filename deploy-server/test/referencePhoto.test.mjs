import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import express from "express";
import { createReferenceCheck, createReferenceGuard, isReferencePictureRequest, referencesPicture } from "../referencePhoto.js";

test("every spelling that could reach the stored picture is recognised", () => {
  for (const p of ["reference.png", "/reference.png", "/a/b/reference.png", "/REFERENCE.PNG", "/Reference.Png", "/reference%2Epng", "/%72eference.png",
    "/reference.pn%67", "/reference%252Epng", "/a%2Freference.png", "/a%5Creference.png", "/a\\reference.png", "/reference.png/", "//reference.png",
    "/x/%2e%2e/reference.png", "/reference.png%3Fv=1", "reference.png?x", "/reference.png%23a", "/refer%0Aence.png", "/reference.png%20", "/reference.png."]) {
    assert.equal(isReferencePictureRequest(p), true, JSON.stringify(p));
  }
  for (const p of ["/", "", "/index.html", "/myreference.png", "/reference.png.html", "/reference.jpg", "/reference", "/reference.pngx", "/img/ref.png", "/%zz"]) {
    assert.equal(isReferencePictureRequest(p), false, JSON.stringify(p));
  }
});

test("using the picture as an address counts, mentioning it does not", () => {
  for (const t of ['<img src="reference.png">', "<img src=reference.png>", "<img src='./reference.png?v=2'>", "body{background:url(reference.png)}",
    'a{background:url( "../img/reference.png" )}', 'fetch("/reference.png")', "img.src = base + 'reference.png'", "const u = `${base}/Reference.PNG`;",
    '<a href="https://my-app.vibebuild.cc/reference.png">', '{"icon":"reference.png"}', '<img srcset="a.png 1x, reference.png 2x">']) {
    assert.equal(referencesPicture(t), true, t);
  }
  for (const t of ["", "<!-- colours taken from reference.png -->", "/* inspired by reference.png */", "// see reference.png for the layout", "the reference.png file",
    '<img src="myreference.png">', '"user-reference.png"', '"reference.pngx"', '"reference.png-old"', "<p>reference image</p>"]) {
    assert.equal(referencesPicture(t), false, t);
  }
});

test("the site is looked at through its text files, remembered for a minute, and unreadable means blocked", async () => {
  let t = 0; let lists = 0; let fail = false;
  const files = { "s/index.html": "<p>hi</p>", "s/js/app.js": 'x.src="reference.png"', "s/reference.png": "binary", "s/notes.md": '"reference.png"' };
  const shows = createReferenceCheck({ list: async () => { lists++; if (fail) throw new Error("down"); return Object.keys(files); }, read: async (p) => files[p], now: () => t });
  assert.equal(await shows("s"), true);
  assert.equal(await shows("s"), true);
  assert.equal(lists, 1);
  delete files["s/js/app.js"]; t += 61_000;
  assert.equal(await shows("s"), false, "a note that names the file is not the site showing it");
  t += 61_000; fail = true;
  assert.equal(await shows("s"), false);
  fail = false; files["s/index.html"] = '<img src="reference.png">';
  assert.equal(await shows("s"), true, "a failed look is not remembered");
});

// The two kinds of route the server has: /p/<site>/* (express has decoded the path) and the host catch-all (it has not).
async function serving(shows) {
  const app = express();
  const blocked = createReferenceGuard(async (s) => shows.includes(s), () => "not found");
  const serve = async (site, path, res) => { if (await blocked(site, path, res)) return; res.send("FILE-OR-FALLBACK"); };
  app.get("/p/:site/*", (req, res) => serve(req.params.site, "/" + req.params[0], res));
  app.get("*", (req, res) => serve(req.headers["x-site"], req.path, res));
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const get = (path, site, method = "GET") => new Promise((resolve, reject) => { // the path goes out exactly as written
    const req = http.request({ host: "127.0.0.1", port: srv.address().port, path, method, headers: { "x-site": site } }, (res) => { let body = ""; res.on("data", (d) => { body += d; }); res.on("end", () => resolve({ status: res.statusCode, cache: res.headers["cache-control"], body })); });
    req.on("error", reject); req.end();
  });
  return { get, close: () => srv.close() };
}

test("through the routes: blocked under every spelling, with no fallback; served where the site displays it", async () => {
  const { get, close } = await serving(["shows"]);
  const spellings = ["/reference.png", "/REFERENCE.PNG", "/reference%2Epng", "/%72eference.png", "/reference%252Epng", "/reference.png/", "//reference.png",
    "/x/..%2Freference.png", "/reference.png?v=1", "/reference.png%3Fv=1", "/reference.png%23", "/refer%0Aence.png", "/a/reference.png"];
  for (const prefix of ["", "/p/leaky"]) {
    for (const s of spellings) {
      const r = await get(prefix + s, "leaky");
      assert.deepEqual([r.status, r.body, r.cache], [404, "not found", "no-store"], prefix + s);
    }
    assert.equal((await get(prefix + "/reference.png", "leaky", "HEAD")).status, 404);
    assert.equal((await get(prefix + "/index.html", "leaky")).body, "FILE-OR-FALLBACK");
  }
  assert.equal((await get("/reference.png", "shows")).status, 200);
  assert.equal((await get("/p/shows/reference.png", "leaky")).status, 200);
  close();
});

test("the server asks before it reads anything for a request", () => {
  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /async function serveFromStorage\([^)]*\{[^}]*\} = \{\}\) \{\n  if \(await blockedReferencePicture\(subdomain, reqPath, res\)\) return;/);
});
