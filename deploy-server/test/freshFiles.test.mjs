import { test } from "node:test";
import assert from "node:assert/strict";
import { createFreshFiles, safePagePath } from "../freshFiles.js";

test("fresh files: served until the time runs out, dropped by a site clear, bounded", () => {
  let t = 0;
  const f = createFreshFiles({ ttlMs: 1000, maxEntries: 2, now: () => t });
  f.set("a/index.html", Buffer.from("1"));
  assert.equal(f.get("a/index.html").toString(), "1");
  t = 1000;
  assert.equal(f.get("a/index.html"), null);
  f.set("a/index.html", Buffer.from("2")); f.set("ab/index.html", Buffer.from("3"));
  f.clear("a");
  assert.equal(f.get("a/index.html"), null);
  assert.equal(f.get("ab/index.html").toString(), "3");
  f.set("b/x.html", Buffer.from("4")); f.set("c/x.html", Buffer.from("5"));
  assert.equal(f.size, 2);
  assert.equal(f.get("ab/index.html"), null);
});

test("only a plain relative HTML page path is accepted", () => {
  for (const ok of ["index.html", "pages/about.htm", "a-b_c.HTML"]) assert.equal(safePagePath(ok), ok);
  for (const bad of ["/index.html", "../x.html", "a/../b.html", ".env.html", "a//b.html", "x.js", "a\\b.html", "", null, "a b.html", "x".repeat(200) + ".html"]) assert.equal(safePagePath(bad), null, String(bad));
});
