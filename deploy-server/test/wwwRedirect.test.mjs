import test from "node:test";
import assert from "node:assert/strict";
import { wwwRedirectTarget, subdomainFromHost } from "../hostRouting.js";

test("www.vibebuild.cc goes to the apex with the same path and query", () => {
  assert.equal(wwwRedirectTarget({ host: "www.vibebuild.cc" }, "vibebuild.cc", "/"), "https://vibebuild.cc/");
  assert.equal(wwwRedirectTarget({ host: "WWW.vibebuild.cc:443" }, "vibebuild.cc", "/faq?x=1"), "https://vibebuild.cc/faq?x=1");
  assert.equal(wwwRedirectTarget({ "x-forwarded-host": "www.vibebuild.cc", host: "vibecoder-deploy.fly.dev" }, "vibebuild.cc", "/blog"), "https://vibebuild.cc/blog");
});

test("no open redirect: odd paths fall back to the root", () => {
  assert.equal(wwwRedirectTarget({ host: "www.vibebuild.cc" }, "vibebuild.cc", "//evil.example/x"), "https://vibebuild.cc/");
  assert.equal(wwwRedirectTarget({ host: "www.vibebuild.cc" }, "vibebuild.cc", undefined), "https://vibebuild.cc/");
});

test("published apps, custom domains and the apex are untouched", () => {
  for (const host of ["myapp.vibebuild.cc", "vibebuild.cc", "www.example.com", "wwwx.vibebuild.cc", "www.myapp.vibebuild.cc", ""]) {
    assert.equal(wwwRedirectTarget({ host }, "vibebuild.cc", "/"), null, host);
  }
  assert.equal(subdomainFromHost("myapp.vibebuild.cc", "vibebuild.cc"), "myapp");
});
