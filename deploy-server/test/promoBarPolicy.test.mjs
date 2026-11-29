import test from "node:test";
import assert from "node:assert/strict";
import { promoScript, promoReportOnlyScript } from "../promoBar.js";
import { promoBarControlEnabled, shouldHidePromoBar, createHideLookup, injectPromo } from "../promoBarPolicy.js";

const PAGE = "<html><body><h1>Shop</h1></body></html>";

test("the switch is off unless it holds an on-word", () => {
  assert.equal(promoBarControlEnabled({}), false);
  for (const v of ["", "0", "false", "off", "no", "banana"]) assert.equal(promoBarControlEnabled({ VIBEBUILD_PROMO_BAR_CONTROL: v }), false, v);
  for (const v of ["1", "true", "On", " yes "]) assert.equal(promoBarControlEnabled({ VIBEBUILD_PROMO_BAR_CONTROL: v }), true, v);
});

test("switch off: the page is byte-identical to the pre-control output, whatever is stored", () => {
  const before = PAGE.replace("</body>", promoScript("my-app") + "</body>"); // what injectAds produced before the control existed
  for (const hideSetting of [true, false, undefined]) {
    for (const host of ["subdomain", "custom"]) {
      const hideBar = shouldHidePromoBar({ controlEnabled: false, hideSetting, host });
      assert.equal(hideBar, false);
      assert.equal(injectPromo(PAGE, { mode: "promo", subdomain: "my-app", adsenseScript: null, hideBar }), before);
    }
  }
  // and a page with no </body> still gets the bar appended
  assert.equal(injectPromo("<p>x</p>", { mode: "promo", subdomain: "a", adsenseScript: null }), "<p>x</p>" + promoScript("a"));
});

test("switch on, nothing stored: the bar stays (default is shown)", () => {
  assert.equal(shouldHidePromoBar({ controlEnabled: true, hideSetting: false, host: "subdomain" }), false);
  assert.equal(shouldHidePromoBar({ controlEnabled: true, hideSetting: undefined, host: "subdomain" }), false);
  assert.equal(shouldHidePromoBar({ controlEnabled: true, hideSetting: "true", host: "subdomain" }), false); // only a real true hides
});

test("switch on, creator hid it: gone on a subdomain and on a verified custom domain, only the Report link remains", () => {
  for (const host of ["subdomain", "custom"]) {
    const hideBar = shouldHidePromoBar({ controlEnabled: true, hideSetting: true, host });
    assert.equal(hideBar, true, host);
    const html = injectPromo(PAGE, { mode: "promo", subdomain: "my-app", adsenseScript: null, hideBar });
    assert.ok(!html.includes("vb-ad"));
    assert.ok(!html.includes("Built with"));
    assert.ok(!html.includes("Try Free"));
    assert.ok(!html.includes("utm_source=builtwith"));
    assert.ok(!html.includes("padding-bottom"));
    assert.match(html, /mailto:abuse@/);
    assert.match(html, /Report/);
    assert.ok(html.startsWith("<html><body><h1>Shop</h1>") && html.endsWith("</body></html>"));
  }
  assert.ok(promoReportOnlyScript().length < promoScript("x").length / 2);
});

test("the bar's own link target (remix / landing url with utm tags) is unchanged", () => {
  const url = "https://vibebuild.cc/?utm_source=builtwith&utm_medium=app_banner&utm_campaign=my-app";
  assert.equal(injectPromo(PAGE, { mode: "promo", subdomain: "my-app", adsenseScript: null }).split(`href="${url}"`).length - 1, 2);
});

test("an unknown host kind never hides", () => {
  assert.equal(shouldHidePromoBar({ controlEnabled: true, hideSetting: true, host: "path" }), false);
});

test("lookup: reads once per minute per app, then again after the cache expires", async () => {
  let t = 0; const reads = [];
  const l = createHideLookup({ read: async (s) => { reads.push(s); return { hidden: true }; }, now: () => t });
  assert.equal(await l.isHidden("my-app"), true);
  t = 59_000; assert.equal(await l.isHidden("my-app"), true);
  assert.deepEqual(reads, ["my-app"]);
  t = 61_000; await l.isHidden("my-app");
  assert.deepEqual(reads, ["my-app", "my-app"]);
});

test("lookup: a failed or erroring read shows the bar, and previews are never looked up", async () => {
  const reads = [];
  const bad = createHideLookup({ read: async (s) => { reads.push(s); throw new Error("db down"); } });
  assert.equal(await bad.isHidden("my-app"), false);
  const err = createHideLookup({ read: async () => ({ error: { code: "42703" } }) }); // column missing: migration not applied
  assert.equal(await err.isHidden("my-app"), false);
  const other = createHideLookup({ read: async (s) => { reads.push(s); return { hidden: true }; } });
  assert.equal(await other.isHidden("preview-0123abcd"), false);
  assert.equal(await other.isHidden(undefined), false);
  assert.deepEqual(reads, ["my-app"]);
});

test("lookup: one app's setting does not leak to another", async () => {
  const l = createHideLookup({ read: async (s) => ({ hidden: s === "quiet-app" }) });
  assert.equal(await l.isHidden("quiet-app"), true);
  assert.equal(await l.isHidden("loud-app"), false);
});

test("lookup: a failed read is retried after a few seconds, not a full minute", async () => {
  let t = 0, calls = 0, ok = false;
  const l = createHideLookup({ read: async () => { calls++; if (!ok) throw new Error("blip"); return { hidden: true }; }, now: () => t });
  assert.equal(await l.isHidden("my-app"), false);
  t = 6_000; ok = true;
  assert.equal(await l.isHidden("my-app"), true);
  assert.equal(calls, 2);
});

test("lookup: a slow read does not hold the page; the bar is shown", async () => {
  const l = createHideLookup({ read: () => new Promise((r) => setTimeout(() => r({ hidden: true }), 300)), timeoutMs: 20 });
  const started = Date.now();
  assert.equal(await l.isHidden("slow-app"), false);
  assert.ok(Date.now() - started < 200);
});

test("lookup: a burst on a cold app sends one query", async () => {
  let calls = 0;
  const l = createHideLookup({ read: async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { hidden: true }; } });
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => l.isHidden("busy-app")));
  assert.deepEqual(all, [true, true, true, true, true]);
  assert.equal(calls, 1);
});
