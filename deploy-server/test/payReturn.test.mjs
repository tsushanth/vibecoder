// The success-return check for apps built before vibe.pay.confirm (payReturn.js). The proxy is a stub; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { createPayReturnCheck, strippedUrl } from "../payReturn.js";

const SID = "cs_test_" + "a".repeat(40);
const req = (url, method = "GET") => { const u = new URL(url, "http://x"); return { method, path: u.pathname, originalUrl: url, query: Object.fromEntries(u.searchParams) }; };
const res = () => { const r = { headers: {}, redirected: null, setHeader(k, v) { r.headers[k.toLowerCase()] = v; }, redirect(code, to) { r.redirected = [code, to]; } }; return r; };
const proxy = (answer) => { const calls = []; const f = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); if (answer instanceof Error) throw answer; return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 }); }; f.calls = calls; return f; };
const run = async (answer, url = `/?vibe_pay=success&session_id=${SID}`) => {
  const fetchImpl = proxy(answer), r = res(), logs = [];
  const done = await createPayReturnCheck({ enabled: true, proxyBase: "https://proxy.test", fetchImpl, log: (e) => logs.push(e) })(req(url), r, "shop");
  return { done, r, calls: fetchImpl.calls, logs };
};

test("tampered URL: a typed ?vibe_pay=success with a made-up session id is redirected to the plain page", async () => {
  const { done, r, calls } = await run({ body: { paid: false, state: "unknown" } }, `/thanks?vibe_pay=success&session_id=${SID}&ref=x`);
  assert.equal(done, true);
  assert.deepEqual(r.redirected, [302, "/thanks?ref=x"]);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.deepEqual(calls.map((c) => [c.url, c.body]), [["https://proxy.test/shop/pay/confirm", { sessionId: SID, peek: true }]]);
  assert.equal(calls[0].headers.origin, undefined, "a server-to-server call carries no browser origin");
});

test("tampered URL with no or a malformed session id: redirected without asking the proxy", async () => {
  for (const url of ["/?vibe_pay=success", "/?vibe_pay=success&session_id=nope", "/?vibe_pay=success&session_id=cs_<x>"]) {
    const { done, r, calls } = await run({ body: { paid: true } }, url);
    assert.equal(done, true, url); assert.deepEqual(r.redirected, [302, "/"]); assert.equal(calls.length, 0);
  }
});

test("a real paid return is served unchanged (the old app shows its thank-you)", async () => {
  const { done, r } = await run({ body: { paid: true, state: "paid" } });
  assert.equal(done, false); assert.equal(r.redirected, null);
});

test("refunded, already used elsewhere, pending: anything but paid is redirected", async () => {
  for (const state of ["refunded", "pending", "expired", "mismatch"]) assert.equal((await run({ body: { paid: false, state } })).done, true, state);
});

test("a 429 fails closed: spending the lookup budget with junk ids cannot get a typed success page served", async () => {
  const { done, r } = await run({ status: 429, body: { error: "pay_rate_limited_ip" } });
  assert.equal(done, true); assert.deepEqual(r.redirected, [302, "/"]);
});

test("fails open when the proxy cannot answer: 5xx, a network error; and logs it", async () => {
  for (const a of [{ status: 502, body: {} }, new Error("down")]) {
    const { done, logs } = await run(a);
    assert.equal(done, false); assert.equal(logs[0].event, "pay_return_unchecked");
  }
});

test("only GET pages with vibe_pay=success are looked at: assets, cancel returns, other pages and the kill switch are untouched", async () => {
  const fetchImpl = proxy({ body: { paid: false } });
  const check = createPayReturnCheck({ enabled: true, proxyBase: "https://proxy.test", fetchImpl });
  for (const url of [`/app.js?vibe_pay=success&session_id=${SID}`, "/?vibe_pay=cancel", "/", "/about?x=1"]) assert.equal(await check(req(url), res(), "shop"), false, url);
  assert.equal(await check(req(`/?vibe_pay=success&session_id=${SID}`, "POST"), res(), "shop"), false);
  assert.equal(await createPayReturnCheck({ enabled: false, fetchImpl })(req(`/?vibe_pay=success&session_id=${SID}`), res(), "shop"), false);
  assert.equal(fetchImpl.calls.length, 0);
});

test("strippedUrl keeps every other parameter and the path", () => {
  assert.equal(strippedUrl(`/a/b?x=1&vibe_pay=success&session_id=${SID}&y=2`), "/a/b?x=1&y=2");
  assert.equal(strippedUrl(`/?session_id=${SID}&vibe_pay=success`), "/");
});
