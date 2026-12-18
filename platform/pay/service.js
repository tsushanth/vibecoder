// Creator-keyed Stripe checkout. The creator pastes their OWN Stripe secret key (vault name STRIPE_SECRET_KEY) and, for the
// webhook, their endpoint signing secret (STRIPE_WEBHOOK_SECRET). The browser may only name a catalog item and a quantity.
// Every result is { status, body, headers? } with short error codes; Stripe's own messages are never passed on.
import { validatePay } from './catalog.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { CONFIRM_EXPAND, buildCheckoutForm, createCheckoutSession, isSessionId, keyMode, retrieveCheckoutSession, sessionIdMode, sessionState, verifyStripeSignature } from './stripe.js';

export const SECRET_KEY_NAME = 'STRIPE_SECRET_KEY';
export const WEBHOOK_SECRET_NAME = 'STRIPE_WEBHOOK_SECRET';
export const DEFAULT_LIMITS = {
    checkoutPerAppPerHour: 60, checkoutPerAppPerDay: 500, checkoutPerIpPerHour: 10, webhookPerIpPerMin: 120,
    // confirm (B7): ids this app issued (or holds an order for) and any other well-formed id have separate budgets, so random ids
    // can never use up what a real buyer needs
    confirmPerIpPerHour: 120, confirmPerAppPerHour: 1200, unissuedConfirmsPerAppPerHour: 300,
    stripeLookupsPerSessionPerHour: 60, stripeLookupsPerAppPerHour: 600, unissuedLookupsPerAppPerHour: 20, unissuedLookupsPerIpPerHour: 5,
    stateCacheMs: 30_000,
};
export const MAX_STATE_CACHE_MS = 30_000; // a refund must show within this long, so no setting may keep an answer longer
const ISSUED_TTL_SEC = 14 * 86_400;
const PATH = /^\/[A-Za-z0-9._~\-/]*$/;
const GATE_STATUS = { app_disabled: 403, limiter_unavailable: 503, bad_request: 400 };
const STRIPE_STATUS = { stripe_key_invalid: 502, stripe_rate_limited: 503, stripe_rejected: 502, stripe_unavailable: 502, stripe_timeout: 504, stripe_bad_response: 502 };
const HANDLED = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);

const err = (status, error, headers) => ({ status, body: { error }, ...(headers ? { headers } : {}) });
const safePath = (p) => typeof p === 'string' && p.length <= 200 && PATH.test(p) && !p.includes('//') && !p.split('/').some((s) => s === '..' || s === '.');

/**
 * Records a paid Checkout Session as an order of `appId`, after checking it is one this platform created for that app and that the
 * money has actually been paid. Shared by the per-app (creator key) webhook and the platform Connect webhook (connect.js).
 * Resolves null when the session is not valid for this app, otherwise { created }.
 */
export async function recordPaidSession({ appId, session, orderStore }) {
    const order = orderFromSession(appId, session);
    return order ? orderStore.record(order) : null;
}

/** The order a paid Checkout Session stands for, or null. Only sessions this platform created for this app, and only once the money has been paid. */
export function orderFromSession(appId, s) {
    if (!s || typeof s !== 'object') return null;
    const meta = s.metadata || {};
    const qty = /^\d{1,3}$/.test(String(meta.vibe_qty)) ? Number(meta.vibe_qty) : 0;
    const valid = s.payment_status === 'paid' && meta.vibe_app === appId
        && typeof s.id === 'string' && s.id.length > 0 && s.id.length <= 255
        && typeof meta.vibe_item === 'string' && meta.vibe_item.length > 0 && meta.vibe_item.length <= 64
        && qty >= 1 && qty <= 100
        && Number.isInteger(s.amount_total) && s.amount_total >= 0
        && typeof s.currency === 'string' && /^[a-z]{3}$/.test(s.currency);
    if (!valid) return null;
    const ref = typeof s.client_reference_id === 'string' && s.client_reference_id.length <= 200 ? s.client_reference_id : null;
    const emailRaw = s.customer_details?.email ?? s.customer_email;
    const email = typeof emailRaw === 'string' && emailRaw.length <= 254 ? emailRaw : null;
    return { appId, sessionId: s.id, itemId: meta.vibe_item, quantity: qty, amountCents: s.amount_total, currency: s.currency, clientReferenceId: ref, customerEmail: email };
}

/** The part of an address that one client controls: the whole IPv4 address, the /64 of an IPv6 one (a client can rotate the rest freely). */
export function ipBucket(ip) {
    const v = String(ip || '');
    if (!v.includes(':') || /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(v)) return v.replace(/^::ffff:/i, '');
    const [head, tail = ''] = v.split('::');
    const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
    const groups = v.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
    return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');
const CLAIM = /^[A-Za-z0-9_-]{32,64}$/;
const claimMatches = (claim, hash) => {
    if (typeof claim !== 'string' || !CLAIM.test(claim) || typeof hash !== 'string' || hash.length !== 64) return false;
    return timingSafeEqual(Buffer.from(sha256(claim), 'hex'), Buffer.from(hash, 'hex'));
};

/**
 * connect (optional): { enabled, platformKey, feeBps, store } — Stripe Connect. When enabled and the app has a connection whose
 * account can take charges, checkout runs on that account with the platform key (Stripe-Account header) and wins over a creator key.
 * Otherwise the creator-key path below is used unchanged.
 */
export function createPayService({ secretStore, limiter, limiterStore, orderStore, auth, fetchImpl, baseDomain, now = () => Date.now(), limits = {}, connect = null }) {
    const lim = { ...DEFAULT_LIMITS, ...limits };
    lim.stateCacheMs = Math.max(0, Math.min(Number(lim.stateCacheMs) || 0, MAX_STATE_CACHE_MS));
    const useConnect = !!(connect?.enabled && connect.platformKey && connect.store);
    const stateCache = new Map(); // confirm: Stripe's last answer per session for a few seconds, so a page that asks on every load does not call Stripe each time

    /** The Stripe accounts this app sells through, in the order checkout uses them: the Connect account (platform key + Stripe-Account), then the
     *  creator's own key (the older manual path). Each is { key, stripeAccount?, mode }. Throws on a store error. */
    async function accountsFor(appId) {
        const out = [];
        const c = useConnect ? await connect.store.get(appId) : null;
        // a test-mode account cannot take live charges (and the other way round)
        if (c?.chargesEnabled && c.livemode === (keyMode(connect.platformKey) === 'live')) out.push({ key: connect.platformKey, stripeAccount: c.accountId, mode: c.livemode ? 'live' : 'test' });
        const own = await secretStore.get(appId, SECRET_KEY_NAME);
        if (own) out.push({ key: own, mode: keyMode(own) });
        return out;
    }

    /** 'none' (no bearer, or nothing to check it with), 'ok', 'invalid' (the token does not verify), 'error' (could not be checked). */
    async function resolveBearer(appId, bearer) {
        if (!bearer || !auth) return { state: 'none', user: null };
        try { const r = await auth.verifySession({ appId, token: bearer }); return r.ok ? { state: 'ok', user: r.user } : { state: 'invalid', user: null }; } catch { return { state: 'error', user: null }; }
    }

    async function bearerUser(appId, bearer) {
        if (!bearer || !auth) return null;
        const s = await auth.verifySession({ appId, token: bearer });
        return s.ok ? s.user : null;
    }

    function originFor(appId, app, requestOrigin) {
        if (requestOrigin) {
            try { const u = new URL(requestOrigin); if (u.protocol === 'https:' && (app.domains || []).includes(u.hostname)) return `https://${u.hostname}`; } catch { /* fall through to the default */ }
        }
        return `https://${appId}.${baseDomain}`;
    }

    return {
        async checkout({ appId, app, ip, origin, bearer, body }) {
            if (!app.enabled) return err(403, 'app_disabled');
            const gate = await limiter.check({ appId, ip });
            if (!gate.ok) return err(GATE_STATUS[gate.reason] || 429, gate.reason, gate.retryAfterSec > 0 ? { 'retry-after': String(gate.retryAfterSec) } : undefined);

            const itemId = body?.item;
            const quantity = body?.quantity === undefined ? 1 : body.quantity;
            const successPath = body?.successPath === undefined ? '/' : body.successPath;
            const cancelPath = body?.cancelPath === undefined ? '/' : body.cancelPath;
            if (typeof itemId !== 'string' || !itemId) return err(400, 'bad_request');
            if (!safePath(successPath) || !safePath(cancelPath)) return err(400, 'bad_path');
            if (!app.manifest?.pay || !validatePay(app.manifest.pay).ok) return err(404, 'payments_not_configured');
            const item = app.manifest.pay.catalog.find((c) => c.id === itemId);
            if (!item) return err(404, 'unknown_item');
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > (item.maxQuantity ?? 1)) return err(400, 'bad_quantity');

            // Connect first (the default), then the creator's own key (the older manual path).
            let key, stripeAccount;
            try { ({ key, stripeAccount } = (await accountsFor(appId))[0] || {}); } catch { return err(500, 'internal'); }
            // same code as before Connect: generated apps already show their "owner hasn't set up payments" message for it
            if (!key) return err(424, 'stripe_key_missing');

            // B3: an SDK that sends strictSession (the current one) gets a stale session token refused instead of the purchase silently turning
            // anonymous (the buyer's "my purchases" would stay empty); the SDK then drops the token and the buyer can try again. Older SDKs baked
            // into published apps do not send it and keep the old behaviour, so none of them breaks.
            let checked = null;
            if (body?.strictSession === true && bearer) {
                checked = await resolveBearer(appId, bearer);
                if (checked.state === 'invalid') return err(401, 'session_expired');
                if (checked.state === 'error') return err(503, 'unavailable');
            }

            // Caps on real Stripe session creation, counted only once the request is valid and a key exists.
            try {
                const hour = Math.floor(now() / 3_600_000), day = Math.floor(now() / 86_400_000);
                const untilHour = 3600 - (Math.floor(now() / 1000) % 3600), untilDay = 86_400 - (Math.floor(now() / 1000) % 86_400);
                if ((await limiterStore.incr(`payip:${appId}:${ip}:${hour}`, 7200)) > lim.checkoutPerIpPerHour) return err(429, 'pay_rate_limited_ip', { 'retry-after': String(untilHour) });
                if ((await limiterStore.incr(`payh:${appId}:${hour}`, 7200)) > lim.checkoutPerAppPerHour) return err(429, 'pay_rate_limited_hour', { 'retry-after': String(untilHour) });
                if ((await limiterStore.incr(`payd:${appId}:${day}`, 2 * 86_400)) > lim.checkoutPerAppPerDay) return err(429, 'pay_daily_cap', { 'retry-after': String(untilDay) });
            } catch { return err(503, 'limiter_unavailable'); }

            const user = checked ? checked.user : await bearerUser(appId, bearer).catch(() => null);
            const base = originFor(appId, app, origin);
            const form = buildCheckoutForm({
                item, quantity, appId,
                successUrl: `${base}${successPath}?vibe_pay=success&session_id={CHECKOUT_SESSION_ID}`,
                cancelUrl: `${base}${cancelPath}?vibe_pay=cancel`,
                clientReferenceId: user?.id, customerEmail: user?.email,
                feeBps: stripeAccount ? connect.feeBps || 0 : 0,
            });
            const r = await createCheckoutSession({ secretKey: key, body: form, fetchImpl, stripeAccount });
            if (!r.ok) return err(STRIPE_STATUS[r.code] || 502, r.code);
            // remember that this app issued this session: confirm spends Stripe lookups freely only on ids it issued (B7)
            await limiterStore.set(`payiss:${appId}:${r.id}`, 1, ISSUED_TTL_SEC).catch(() => {});
            return { status: 200, body: { url: r.url, mode: keyMode(key) } };
        },

        async webhook({ appId, ip, rawBody, signature }) {
            try {
                const minute = Math.floor(now() / 60_000);
                if ((await limiterStore.incr(`payhook:${appId}:${ip}:${minute}`, 120)) > lim.webhookPerIpPerMin) return err(429, 'rate_limited_ip', { 'retry-after': '60' });
            } catch { return err(503, 'limiter_unavailable'); }
            let secret;
            try { secret = await secretStore.get(appId, WEBHOOK_SECRET_NAME); } catch { return err(500, 'internal'); }
            if (!secret) return err(503, 'webhook_not_configured');
            const v = verifyStripeSignature({ rawBody, header: signature, secret, nowSec: Math.floor(now() / 1000) });
            if (!v.ok) return err(400, 'bad_signature');
            let event;
            try { event = JSON.parse(rawBody.toString('utf8')); } catch { return err(400, 'bad_payload'); }
            const s = event?.data?.object;
            if (!event || !HANDLED.has(event.type) || !s || s.object !== 'checkout.session') return { status: 200, body: { received: true, ignored: true } };
            const r = await recordPaidSession({ appId, session: s, orderStore });
            if (!r) return { status: 200, body: { received: true, ignored: true } };
            return { status: 200, body: { received: true, duplicate: !r.created } };
        },

        /**
         * The app-side answer to "is this buyer's payment good right now?", by Checkout Session id (the one in the success URL), never by
         * trusting the URL. The session is looked up on Stripe, on the account this app sells through (the Connect account, else the creator's
         * key), and must be: paid now (not refunded in full, disputed, cancelled or past due; B5), created by this platform for THIS app
         * (metadata and account; another creator's session is not even visible through this app's account), for an item of this app's catalog at
         * the catalog amount (or the amount already recorded), in the mode the app sells in (B6). A paid session is recorded as an order if the
         * webhook has not done it yet (B2). Single use: the first confirm hands this browser a claim; later confirms need that claim or the
         * signed-in buyer the order belongs to, so a session id copied from someone's success URL unlocks nothing.
         * body: { sessionId, claim?, peek? }. peek (the publishing server's check of a success URL): only { paid, state }, never claims.
         */
        async confirm({ appId, app, ip, bearer, body }) {
            if (!app.enabled) return err(403, 'app_disabled');
            const gate = await limiter.check({ appId, ip });
            if (!gate.ok) return err(GATE_STATUS[gate.reason] || 429, gate.reason, gate.retryAfterSec > 0 ? { 'retry-after': String(gate.retryAfterSec) } : undefined);
            const sessionId = body?.sessionId, peek = body?.peek === true;
            if (!isSessionId(sessionId)) return err(400, 'bad_session'); // malformed ids spend nothing
            const hour = Math.floor(now() / 3_600_000), untilHour = 3600 - (Math.floor(now() / 1000) % 3600), ipb = ipBucket(ip);
            const over = (error) => err(429, error, { 'retry-after': String(untilHour) });
            const no = (state) => ({ status: 200, body: { paid: false, state } });
            let found, issued;
            try {
                if ((await limiterStore.incr(`payconfip:${appId}:${ipb}:${hour}`, 7200)) > lim.confirmPerIpPerHour) return over('pay_rate_limited_ip');
            } catch { return err(503, 'limiter_unavailable'); }
            try { found = await orderStore.getBySession({ appId, sessionId }); } catch { return err(500, 'internal'); }
            try {
                issued = !!found || (await limiterStore.get(`payiss:${appId}:${sessionId}`)) > 0;
                if (issued) { if ((await limiterStore.incr(`payconf:${appId}:${hour}`, 7200)) > lim.confirmPerAppPerHour) return over('pay_rate_limited_hour'); }
                else if ((await limiterStore.incr(`payconfx:${appId}:${hour}`, 7200)) > lim.unissuedConfirmsPerAppPerHour) return over('pay_rate_limited_hour');
            } catch { return err(503, 'limiter_unavailable'); }
            const who = peek ? { state: 'none', user: null } : await resolveBearer(appId, bearer);
            if (who.state === 'error') return err(503, 'unavailable');
            const user = who.user; // an invalid token is simply "not signed in" here: an anonymous buyer may hold the session id
            // An order that belongs to a signed-in buyer is shown only to that buyer
            const authorize = (ref) => (ref && (!user || user.id !== ref) ? err(user ? 403 : 401, user ? 'forbidden' : 'unauthorized') : null);
            if (found && !peek) { const denied = authorize(found.clientReferenceId); if (denied) return denied; }

            const cacheKey = `${appId}:${sessionId}`;
            let hit = stateCache.get(cacheKey);
            if (hit && !(now() - hit.at < lim.stateCacheMs)) hit = null;
            let state, order;
            if (hit) ({ state, order } = hit);
            else {
                let accounts;
                try { accounts = await accountsFor(appId); } catch { return err(500, 'internal'); }
                const idMode = sessionIdMode(sessionId);
                accounts = accounts.filter((a) => !idMode || a.mode === idMode); // B6: a test-mode session never counts on a live account, or the reverse
                if (!accounts.length) return no('unknown'); // nothing to look it up with, so nothing can be vouched for
                try {
                    if (issued) {
                        if ((await limiterStore.incr(`paylook:${appId}:${sessionId}:${hour}`, 7200)) > lim.stripeLookupsPerSessionPerHour) return over('pay_rate_limited_session');
                        if ((await limiterStore.incr(`paylooka:${appId}:${hour}`, 7200)) > lim.stripeLookupsPerAppPerHour) return over('pay_rate_limited_hour');
                    } else {
                        if ((await limiterStore.incr(`paylookxi:${appId}:${ipb}:${hour}`, 7200)) > lim.unissuedLookupsPerIpPerHour) return over('pay_rate_limited_ip');
                        if ((await limiterStore.incr(`paylookx:${appId}:${hour}`, 7200)) > lim.unissuedLookupsPerAppPerHour) return over('pay_rate_limited_hour');
                    }
                } catch { return err(503, 'limiter_unavailable'); }
                let r = { ok: false, code: 'stripe_not_found' }, basic = false;
                for (const a of accounts) { // the Connect account first, then the creator's key (a session made before the creator connected)
                    r = await retrieveCheckoutSession({ secretKey: a.key, id: sessionId, fetchImpl, expand: CONFIRM_EXPAND, stripeAccount: a.stripeAccount });
                    if (!r.ok && r.code === 'stripe_key_invalid') {
                        // a restricted key may read Checkout Sessions but not the PaymentIntent, Charge or Subscription behind them: ask again
                        // without the expansions and judge by Stripe's payment_status alone (paid stays proven; a later refund is not seen)
                        const plain = await retrieveCheckoutSession({ secretKey: a.key, id: sessionId, fetchImpl, stripeAccount: a.stripeAccount });
                        if (plain.ok || plain.code === 'stripe_not_found') { r = plain; basic = plain.ok; }
                    }
                    if (r.ok || r.code !== 'stripe_not_found') break;
                }
                if (!r.ok) return r.code === 'stripe_not_found' ? no('unknown') : err(STRIPE_STATUS[r.code] || 502, r.code);
                const sess = r.session;
                if ((sess.metadata || {}).vibe_app !== appId) return no('unknown'); // not a session this platform created for this app
                order = orderFromSession(appId, sess);
                state = basic ? (sess.payment_status === 'paid' ? { paid: true, state: 'paid' } : { paid: false, state: sess.status === 'expired' ? 'expired' : 'pending' }) : sessionState(sess);
                if (!order) return no(state.state === 'expired' ? 'expired' : 'pending');
                // the item and amount must be what this app sells: the amount recorded at purchase, else the catalog's
                const item = (app.manifest?.pay?.catalog || []).find((c) => c.id === order.itemId);
                const agrees = found
                    ? found.itemId === order.itemId && found.quantity === order.quantity && found.amountCents === order.amountCents && found.currency === order.currency
                    : !!item && item.currency === order.currency && item.mode === sess.mode && order.amountCents === item.amountCents * order.quantity && order.quantity <= (item.maxQuantity ?? 1);
                if (!agrees) return no('mismatch');
                if (!found) { try { await orderStore.record(order); } catch { return err(500, 'internal'); } }
                if (stateCache.size > 2000) stateCache.clear();
                stateCache.set(cacheKey, { at: now(), state, order });
            }
            if (peek) return { status: 200, body: { paid: state.paid, state: state.state } };
            const denied = authorize(order.clientReferenceId);
            if (denied) return denied;
            if (!state.paid) return no(state.state);

            // single use
            let fresh = false, claim;
            try {
                const row = found?.claimHash ? found : await orderStore.getBySession({ appId, sessionId });
                if (row && !row.claimHash) {
                    claim = randomBytes(24).toString('base64url');
                    fresh = await orderStore.claim({ appId, sessionId, claimHash: sha256(claim) });
                    if (!fresh) claim = undefined; // another browser claimed it in the same instant
                }
                if (!fresh) {
                    const now2 = row?.claimHash ? row : await orderStore.getBySession({ appId, sessionId });
                    const ownBuyer = !!(order.clientReferenceId && user && user.id === order.clientReferenceId);
                    if (!ownBuyer && !claimMatches(body?.claim, now2?.claimHash)) return no('already_confirmed');
                }
            } catch { return err(500, 'internal'); }
            const o = { itemId: order.itemId, quantity: order.quantity, amountCents: order.amountCents, currency: order.currency, status: 'paid', ...(state.refundedCents ? { refundedCents: state.refundedCents } : {}) };
            return { status: 200, body: { paid: true, state: 'paid', fresh, ...(claim ? { claim } : {}), order: o } };
        },

        async orders({ appId, app, ip, bearer }) {
            if (!app.enabled) return err(403, 'app_disabled');
            const user = await bearerUser(appId, bearer).catch(() => null);
            if (!user) return err(401, 'unauthorized');
            const gate = await limiter.check({ appId, ip });
            if (!gate.ok) return err(GATE_STATUS[gate.reason] || 429, gate.reason, gate.retryAfterSec > 0 ? { 'retry-after': String(gate.retryAfterSec) } : undefined);
            let orders = await orderStore.listForUser({ appId, userId: user.id });
            // B6: test-mode purchases stop counting once the app sells in live mode (and the reverse): the session id says which mode it was taken in
            let mode = null;
            try { mode = (await accountsFor(appId))[0]?.mode ?? null; } catch { return err(500, 'internal'); }
            if (mode) orders = orders.filter((o) => { const m = sessionIdMode(o.sessionId); return !m || m === mode; });
            return { status: 200, body: { orders } };
        },
    };
}
