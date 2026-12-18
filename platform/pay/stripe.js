// Stripe pieces for creator-keyed checkout: webhook signature verification, Checkout Session request building and the REST call.
// Nothing here logs or returns Stripe's own error text: it can contain key fragments or card data.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const TOLERANCE_SEC = 300;
const STRIPE_API = 'https://api.stripe.com/v1/checkout/sessions';
const MAX_HEADER = 1024;
const MAX_RESPONSE = 256 * 1024;

export const keyMode = (key) => (/^(sk|rk)_test_/.test(String(key)) ? 'test' : 'live');

/** Verifies a Stripe-Signature header (t=...,v1=...[,v1=...]) over `${t}.${rawBody}` with the creator's webhook signing secret. */
export function verifyStripeSignature({ rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000), toleranceSec = TOLERANCE_SEC }) {
    if (!secret) return { ok: false, reason: 'no_secret' };
    if (typeof header !== 'string' || !header) return { ok: false, reason: 'missing_header' };
    if (header.length > MAX_HEADER) return { ok: false, reason: 'malformed' };
    let t = null; const sigs = [];
    for (const part of header.split(',')) {
        const i = part.indexOf('=');
        if (i < 1) continue;
        const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
        if (k === 't' && /^\d{1,12}$/.test(v)) t = Number(v);
        else if (k === 'v1') sigs.push(v);
    }
    if (t === null || !sigs.length) return { ok: false, reason: 'malformed' };
    if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, reason: 'stale' };
    const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
    let match = false;
    for (const s of sigs) {
        const given = /^[0-9a-fA-F]{64}$/.test(s) ? Buffer.from(s, 'hex') : null;
        if (given && timingSafeEqual(given, expected)) match = true; // keep scanning: constant work per signature
    }
    return match ? { ok: true } : { ok: false, reason: 'mismatch' };
}

/** Form body for POST /v1/checkout/sessions. Amount, currency and name come from the catalog item only. */
export function buildCheckoutForm({ item, quantity, successUrl, cancelUrl, appId, clientReferenceId, customerEmail, feeBps = 0 }) {
    const p = new URLSearchParams();
    p.set('mode', item.mode);
    p.set('success_url', successUrl);
    p.set('cancel_url', cancelUrl);
    p.set('line_items[0][quantity]', String(quantity));
    p.set('line_items[0][price_data][currency]', item.currency);
    p.set('line_items[0][price_data][unit_amount]', String(item.amountCents));
    p.set('line_items[0][price_data][product_data][name]', item.name);
    if (item.mode === 'subscription') p.set('line_items[0][price_data][recurring][interval]', item.interval);
    if (clientReferenceId) p.set('client_reference_id', clientReferenceId);
    if (customerEmail) p.set('customer_email', customerEmail);
    p.set('metadata[vibe_app]', appId);
    p.set('metadata[vibe_item]', item.id);
    p.set('metadata[vibe_qty]', String(quantity));
    // Connect platform fee (STRIPE_CONNECT_FEE_BPS, 0 = none). Only sent when above zero, so today's sessions carry no fee at all.
    if (feeBps > 0) {
        if (item.mode === 'subscription') p.set('subscription_data[application_fee_percent]', String(feeBps / 100));
        else p.set('payment_intent_data[application_fee_amount]', String(Math.floor((item.amountCents * quantity * feeBps) / 10_000)));
    }
    return p.toString();
}

const isStripeUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname === 'checkout.stripe.com' && !x.username && !x.password; } catch { return false; } };

/** stripeAccount: a connected account id (Stripe Connect direct charge); the session is created on that account with the platform key. */
export async function createCheckoutSession({ secretKey, body, fetchImpl, timeoutMs = 10_000, stripeAccount }) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl(STRIPE_API, {
            method: 'POST',
            headers: { authorization: `Bearer ${secretKey}`, 'content-type': 'application/x-www-form-urlencoded', ...(stripeAccount ? { 'stripe-account': stripeAccount } : {}) },
            body, redirect: 'manual', signal: ctrl.signal,
        });
        const s = res.status;
        if (s === 401 || s === 403) return { ok: false, code: 'stripe_key_invalid' };
        if (s === 429) return { ok: false, code: 'stripe_rate_limited' };
        if (s >= 500) return { ok: false, code: 'stripe_unavailable' };
        if (s >= 400) return { ok: false, code: 'stripe_rejected' };
        if (s < 200 || s >= 300) return { ok: false, code: 'stripe_bad_response' };
        const text = await res.text();
        let j; try { j = text.length <= MAX_RESPONSE ? JSON.parse(text) : null; } catch { j = null; }
        if (!j || typeof j.id !== 'string' || !isStripeUrl(j.url)) return { ok: false, code: 'stripe_bad_response' };
        return { ok: true, url: j.url, id: j.id };
    } catch (e) {
        return { ok: false, code: e?.name === 'AbortError' ? 'stripe_timeout' : 'stripe_unavailable' };
    } finally { clearTimeout(timer); }
}

const SESSION_ID = /^cs_[A-Za-z0-9_]{6,200}$/;
export const isSessionId = (v) => typeof v === 'string' && SESSION_ID.test(v);
/** 'test' or 'live' from a Checkout Session id (cs_test_ / cs_live_), else null. */
export const sessionIdMode = (id) => /^cs_(test|live)_/.exec(String(id))?.[1] ?? null;

/** What confirm asks Stripe to expand: the charge behind a payment (refunds, disputes) and the subscription behind a subscription checkout. */
export const CONFIRM_EXPAND = ['payment_intent.latest_charge', 'subscription'];

/**
 * GET /v1/checkout/sessions/:id. stripeAccount: a connected account id; the session is then looked up ON that account (Stripe answers 404
 * for a session of any other account, so a session id from another creator can never be read through this app's connection).
 * The same hardening as createCheckoutSession; Stripe's own text is never returned.
 */
export async function retrieveCheckoutSession({ secretKey, id, fetchImpl, timeoutMs = 10_000, expand = [], stripeAccount }) {
    if (!isSessionId(id)) return { ok: false, code: 'stripe_not_found' };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const query = expand.length ? `?${expand.map((e) => `expand%5B%5D=${encodeURIComponent(e)}`).join('&')}` : '';
        const res = await fetchImpl(`${STRIPE_API}/${encodeURIComponent(id)}${query}`, {
            method: 'GET', headers: { authorization: `Bearer ${secretKey}`, ...(stripeAccount ? { 'stripe-account': stripeAccount } : {}) }, redirect: 'manual', signal: ctrl.signal,
        });
        const s = res.status;
        if (s === 404) return { ok: false, code: 'stripe_not_found' };
        if (s === 401 || s === 403) return { ok: false, code: 'stripe_key_invalid' };
        if (s === 429) return { ok: false, code: 'stripe_rate_limited' };
        if (s >= 500) return { ok: false, code: 'stripe_unavailable' };
        if (s >= 400) return { ok: false, code: 'stripe_rejected' };
        if (s < 200 || s >= 300) return { ok: false, code: 'stripe_bad_response' };
        const text = await res.text();
        let j; try { j = text.length <= MAX_RESPONSE ? JSON.parse(text) : null; } catch { j = null; }
        if (!j || j.object !== 'checkout.session' || j.id !== id) return { ok: false, code: 'stripe_bad_response' };
        return { ok: true, session: j };
    } catch (e) {
        return { ok: false, code: e?.name === 'AbortError' ? 'stripe_timeout' : 'stripe_unavailable' };
    } finally { clearTimeout(timer); }
}

/**
 * The CURRENT state of a retrieved Checkout Session (fetched with CONFIRM_EXPAND), from Stripe's own fields:
 *   { paid: true, state: 'paid', refundedCents? }       money taken, not refunded in full, not disputed, subscription active or trialing
 *   { paid: false, state: 'refunded' | 'disputed' | 'cancelled' | 'past_due' | 'expired' | 'pending' }
 * 'pending' also covers anything that cannot be judged (a charge or subscription that came back unexpanded): never "paid" by default.
 */
export function sessionState(s) {
    if (!s || s.object !== 'checkout.session') return { paid: false, state: 'pending' };
    if (s.payment_status !== 'paid') return { paid: false, state: s.status === 'expired' ? 'expired' : 'pending' };
    if (s.mode === 'subscription') {
        const sub = s.subscription;
        if (!sub || typeof sub !== 'object') return { paid: false, state: 'pending' };
        if (sub.status === 'active' || sub.status === 'trialing') return { paid: true, state: 'paid' };
        if (sub.status === 'past_due') return { paid: false, state: 'past_due' };
        return { paid: false, state: 'cancelled' };
    }
    const pi = s.payment_intent;
    const ch = pi && typeof pi === 'object' ? pi.latest_charge : null;
    if (!ch || typeof ch !== 'object') return { paid: false, state: 'pending' };
    if (ch.disputed === true) return { paid: false, state: 'disputed' };
    const refunded = Number.isInteger(ch.amount_refunded) ? ch.amount_refunded : 0;
    if (ch.refunded === true || (Number.isInteger(s.amount_total) && refunded >= s.amount_total && refunded > 0)) return { paid: false, state: 'refunded' };
    return refunded > 0 ? { paid: true, state: 'paid', refundedCents: refunded } : { paid: true, state: 'paid' };
}
