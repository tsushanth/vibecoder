import test from "node:test";
import assert from "node:assert/strict";
import { removeSiteFiles } from "../removeSite.js";

// A storage bucket with folder listing, paging and removal.
function bucket(paths, { listError = null, removeError = null } = {}) {
  const files = new Set(paths);
  const calls = [];
  return {
    files,
    calls,
    list: async (folder, { limit, offset = 0 }) => {
      calls.push(folder);
      if (listError) return { data: null, error: { message: listError } };
      const entries = new Map();
      for (const f of [...files].sort()) {
        if (!f.startsWith(`${folder}/`)) continue;
        const [name, ...rest] = f.slice(folder.length + 1).split("/");
        entries.set(name, { name, metadata: rest.length ? null : {} });
      }
      return { data: [...entries.values()].slice(offset, offset + limit), error: null };
    },
    remove: async (batch) => {
      if (removeError) return { data: null, error: { message: removeError } };
      assert.ok(batch.length <= 100);
      for (const p of batch) files.delete(p);
      return { data: [], error: null };
    },
  };
}

test("removes every file of the site, in folders too, and nothing of a site whose name starts the same", async () => {
  const others = ["prev-0123abcd0/index.html", "prev-0123abc/index.html", "prev-0123abcd-x/index.html", "preview-0123abcd-012/index.html"];
  const b = bucket(["prev-0123abcd/index.html", "prev-0123abcd/assets/app.js", "prev-0123abcd/assets/img/a.png", ...others]);
  assert.equal(await removeSiteFiles(b, "prev-0123abcd"), 3);
  assert.deepEqual([...b.files].sort(), others.sort());
});

test("a site with more files than one listing holds is removed completely", async () => {
  const b = bucket(Array.from({ length: 2300 }, (_, i) => `big-site/f${String(i).padStart(5, "0")}.txt`));
  assert.equal(await removeSiteFiles(b, "big-site"), 2300);
  assert.equal(b.files.size, 0);
});

test("a site that has no files is fine", async () => {
  assert.equal(await removeSiteFiles(bucket([]), "never-was"), 0);
});

test("a listing or removal failure is thrown, never answered as done", async () => {
  await assert.rejects(removeSiteFiles(bucket(["a-site/x"], { listError: "down" }), "a-site"), /Listing failed/);
  await assert.rejects(removeSiteFiles(bucket(["a-site/x"], { removeError: "denied" }), "a-site"), /Removal failed/);
});

test("an empty or path-like name is refused before storage is asked", async () => {
  const b = bucket(["a-site/x"]);
  for (const bad of ["", null, undefined, ".", "..", "a-site/", "a-site/x", "../a", "A-Site", "-a"]) await assert.rejects(removeSiteFiles(b, bad), /Invalid site name/);
  assert.deepEqual(b.calls, []); assert.equal(b.files.size, 1);
});
