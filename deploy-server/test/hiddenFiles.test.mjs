import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isHiddenPath } from "../hiddenFiles.js";
import { stripPrivateFiles } from "../publishFilter.js";

test("every spelling that could reach a repository, environment or key file is recognised", () => {
  for (const p of ["/.git/config", ".git/config", "/.GIT/CONFIG", "/.Git/HEAD", "/a/b/.git/config", "/%2egit/config", "/%2Egit%2Fconfig", "/%252egit/config",
    "/.g%69t/config", "/x/%2e%2e/.git/config", "/a%5C.git%5Cconfig", "/a\\.git\\config", "//.git//config", "/.git", "/.git/", "/.git./config", "/.git%20/config",
    "/.gi%0At/config", "/.git%3Fa=1", "/.env", "/.ENV.production", "/%2eenv", "/app/.env.local", "/.npmrc", "/.aws/credentials", "/.claude/settings.json",
    "/server.pem", "/a/private.KEY", "/id_rsa", "/credentials.json", "/service-account-prod.json", "/x-firebase-adminsdk-1.json", "/release.keystore"]) {
    assert.equal(isHiddenPath(p), true, JSON.stringify(p));
  }
  for (const p of ["/", "", "/index.html", "/./index.html", "/a/../index.html", "/.well-known/assetlinks.json", "/git/config", "/env.js", "/my.git.js",
    "/keys.js", "/api.key.js", "/monkey", "/data/credentials.js", "/manifest.json", "/%zz", "/file%20name.png"]) {
    assert.equal(isHiddenPath(p), false, JSON.stringify(p));
  }
});

test("a deploy leaves those files out", () => {
  const kept = stripPrivateFiles(["index.html", ".git/config", "app/.git/HEAD", ".env", "js/app.js", ".well-known/assetlinks.json", "vibe.manifest.json"].map((name) => ({ name })));
  assert.deepEqual(kept.map((f) => f.name), ["index.html", "js/app.js", ".well-known/assetlinks.json"]);
});

test("the server refuses before it reads anything", () => {
  const src = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("async function serveFromStorage"));
  assert.ok(body.indexOf("isHiddenPath(reqPath)") > 0 && body.indexOf("isHiddenPath(reqPath)") < body.indexOf(".download("));
});
