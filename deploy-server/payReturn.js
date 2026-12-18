// Return from Stripe Checkout: an app is sent back to `/<path>?vibe_pay=success&session_id=cs_...`. Apps built before vibe.pay.confirm
// existed (their vibe.js is baked into their files, so they cannot be updated without a rebuild) read `?vibe_pay=success` straight from the
// address bar and show their thank-you. Anyone can type that, so before such a page is served this asks the payments proxy whether the
// session is really paid for this app (`POST /<app>/pay/confirm` with peek: only { paid, state }, never a claim, never the order). When the
// proxy says it is NOT paid, the page is redirected to the same address without vibe_pay and session_id, so the app shows its normal page.
//
// Fails open: when the proxy cannot answer (timeout, 5xx, network; a 429 fails closed, see below) the page is served as it is and the event is logged. The forged
// thank-you is only ever shown to the person who typed the address, and the proxy itself never records or confirms anything unpaid.
// On by default; PAY_RETURN_CHECK=off on vibecoder-deploy is the kill switch.
const SESSION_ID = /^cs_[A-Za-z0-9_]{6,200}$/;
const PAGE = /^(?:\/|.*\/[^./]*|.*\.html?)$/i; // a page, not an asset

/** The address without vibe_pay and session_id (other query parameters and their order are kept). */
export function strippedUrl(originalUrl) {
  const u = new URL(originalUrl, "http://x");
  u.searchParams.delete("vibe_pay");
  u.searchParams.delete("session_id");
  const q = u.searchParams.toString();
  return `${u.pathname}${q ? `?${q}` : ""}`;
}

export function createPayReturnCheck({ enabled = false, proxyBase = "https://vibe-proxy.vibebuild.cc", fetchImpl = fetch, timeoutMs = 4000, log = () => {} } = {}) {
  /** Resolves true when it answered (a redirect), false when the page should be served normally. */
  return async function check(req, res, appId) {
    if (!enabled || req.method !== "GET" || req.query?.vibe_pay !== "success" || !PAGE.test(req.path || "/")) return false;
    const sid = typeof req.query.session_id === "string" ? req.query.session_id : "";
    let verdict = "unpaid";
    if (SESSION_ID.test(sid)) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const r = await fetchImpl(`${proxyBase}/${encodeURIComponent(appId)}/pay/confirm`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: sid, peek: true }), signal: ctrl.signal, redirect: "manual",
        });
        const j = r.status === 200 ? await r.json().catch(() => null) : null;
        // 429 fails CLOSED: otherwise anyone could spend the per-app lookup budget with made-up ids and then have a typed
        // ?vibe_pay=success served. A real buyer's session has its own, much larger budget on the proxy, and the order is
        // recorded by the webhook either way; the worst case for them is the app's plain page instead of its thank-you.
        verdict = r.status === 429 ? "unpaid" : j && j.paid === true ? "paid" : j && j.paid === false ? "unpaid" : "unchecked";
        if (verdict === "unchecked") log({ event: "pay_return_unchecked", status: r.status });
      } catch (e) {
        verdict = "unchecked";
        log({ event: "pay_return_unchecked", status: e?.name === "AbortError" ? "timeout" : "network" });
      } finally { clearTimeout(timer); }
    }
    if (verdict !== "unpaid") return false;
    log({ event: "pay_return_refused" });
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, strippedUrl(req.originalUrl || req.url || "/"));
    return true;
  };
}
