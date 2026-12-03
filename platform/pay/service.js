// Creator-keyed Stripe checkout. The creator pastes their OWN Stripe secret key (vault name STRIPE_SECRET_KEY) and, for the
// webhook, their endpoint signing secret (STRIPE_WEBHOOK_SECRET). The browser may only name a catalog item and a quantity.
// Every result is { status, body, headers? } with short error codes; Stripe's own messages are never passed on.
import { validatePay } from './catalog.js';
import { CONFIRM_EXPAND, buildCheckoutForm, createCheckoutSession, isSessionId, keyMode, retrieveCheckoutSession, sessionState, verifyStripeSignature } from './stripe.js';

export const SECRET_KEY_NAME = 'STRIPE_SECRET_KEY';
export const WEBHOOK_SECRET_NAME = 'STRIPE_WEBHOOK_SECRET';
export const DEFAULT_LIMITS = { checkoutPerAppPerHour: 60, checkoutPerAppPerDay: 500, checkoutPerIpPerHour: 10, webhookPerIpPerMin: 120, confirmPerIpPerHour: 120, confirmPerAppPerHour: 1200, stripeLookupsPerSessionPerHour: 60, stripeLookupsPerAppPerHour: 600, unissuedLookupsPerAppPerHour: 20, unissuedLookupsPerIpPerHour: 5, unissuedConfirmsPerAppPerHour: 300, stateCacheMs: 30_000 };
export const MAX_STATE_CACHE_MS = 30_000; // a refund must show within this long, so no setting may keep an answer longer
const PATH = /^\/[A-Za-z0-9._~\-/]*$/;
const GATE_STATUS = { app_disabled: 403, limiter_unavailable: 503, bad_request: 400 };
const STRIPE_STATUS = { stripe_key_invalid: 502, stripe_rate_limited: 503, stripe_rejected: 502, stripe_unavailable: 502, stripe_timeout: 504, stripe_bad_response: 502 };
const HANDLED = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);

/** The order a paid Checkout Session stands for, or null. Only sessions this platform created for this app, and only once the money has been paid. */
export function orderFromSession(appId, s) {
    if (!s || s.object !== 'checkout.session') return null;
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
const MODE_OF_ID = /^cs_(test|live)_/;

const err = (status, error, headers) => ({ status, body: { error }, ...(headers ? { headers } : {}) });
const safePath = (p) => typeof p === 'string' && p.length <= 200 && PATH.test(p) && !p.includes('//') && !p.split('/').some((s) => s === '..' || s === '.');

// verify: the flag-gated truth fixes (PAY_VERIFY_ENABLED). Off, behaviour is exactly what it was: no confirm route, and a stale session token
// still makes the purchase anonymous. On, confirm() exists and a bearer that does not verify is refused instead of silently dropped.
export function createPayService({ secretStore, limiter, limiterStore, orderStore, auth, fetchImpl, baseDomain, now = () => Date.now(), limits = {}, verify = false }) {
    const lim = { ...DEFAULT_LIMITS, ...limits };
    lim.stateCacheMs = Math.max(0, Math.min(Number(lim.stateCacheMs) || 0, MAX_STATE_CACHE_MS));
    const stateCache = new Map(); // confirm: the last answer per session for a few seconds, so a page that asks on every load does not call Stripe each time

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

            let key;
            try { key = await secretStore.get(appId, SECRET_KEY_NAME); } catch { return err(500, 'internal'); }
            if (!key) return err(424, 'stripe_key_missing');

            // verify on: a token that is present but does not verify is refused before anything is counted or any Stripe call is made (a database
            // error while checking is a 503, not "your session ended"; with no auth service configured there is nothing to refuse)
            let bearerChecked = null;
            if (verify && bearer) {
                bearerChecked = await resolveBearer(appId, bearer);
                if (bearerChecked.state === 'invalid') return err(401, 'session_expired');
                if (bearerChecked.state === 'error') return err(503, 'unavailable');
            }
            // Caps on real Stripe session creation, counted only once the request is valid and a key exists.
            try {
                const hour = Math.floor(now() / 3_600_000), day = Math.floor(now() / 86_400_000);
                const untilHour = 3600 - (Math.floor(now() / 1000) % 3600), untilDay = 86_400 - (Math.floor(now() / 1000) % 86_400);
                if ((await limiterStore.incr(`payip:${appId}:${verify ? ipBucket(ip) : ip}:${hour}`, 7200)) > lim.checkoutPerIpPerHour) return err(429, 'pay_rate_limited_ip', { 'retry-after': String(untilHour) });
                if ((await limiterStore.incr(`payh:${appId}:${hour}`, 7200)) > lim.checkoutPerAppPerHour) return err(429, 'pay_rate_limited_hour', { 'retry-after': String(untilHour) });
                if ((await limiterStore.incr(`payd:${appId}:${day}`, 2 * 86_400)) > lim.checkoutPerAppPerDay) return err(429, 'pay_daily_cap', { 'retry-after': String(untilDay) });
            } catch { return err(503, 'limiter_unavailable'); }

            const user = verify ? bearerChecked?.user ?? null : await bearerUser(appId, bearer).catch(() => null);
            const base = originFor(appId, app, origin);
            const form = buildCheckoutForm({
                item, quantity, appId,
                successUrl: `${base}${successPath}?vibe_pay=success&session_id={CHECKOUT_SESSION_ID}`,
                cancelUrl: `${base}${cancelPath}?vibe_pay=cancel`,
                clientReferenceId: user?.id, customerEmail: user?.email,
            });
            const r = await createCheckoutSession({ secretKey: key, body: form, fetchImpl });
            if (!r.ok) return err(STRIPE_STATUS[r.code] || 502, r.code);
            // remember that this app issued this session: confirm spends Stripe lookups freely only on ids it issued
            if (verify) await limiterStore.set(`payiss:${appId}:${r.id}`, 1, 14 * 86_400).catch(() => {});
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
            const order = orderFromSession(appId, s);
            if (!order) return { status: 200, body: { received: true, ignored: true } };
            const r = await orderStore.record(order);
            return { status: 200, body: { received: true, duplicate: !r.created } };
        },

        // The app-side answer to "is this buyer's payment good right now?", by Checkout Session id (the one in the success URL), never by trusting
        // the URL. Every answer comes from Stripe's CURRENT state of that session (paid, refunded in full, disputed, subscription cancelled or past
        // due), cached for a few seconds. An order we recorded is not enough on its own: money can go back after it was recorded.
        // Returns only what the buyer bought, never an email or a key.
        async confirm({ appId, app, ip, bearer, body }) {
            if (!verify) return err(404, 'not_found');
            if (!app.enabled) return err(403, 'app_disabled');
            const gate = await limiter.check({ appId, ip });
            if (!gate.ok) return err(GATE_STATUS[gate.reason] || 429, gate.reason, gate.retryAfterSec > 0 ? { 'retry-after': String(gate.retryAfterSec) } : undefined);
            const sessionId = body?.sessionId;
            if (!isSessionId(sessionId)) return err(400, 'bad_session'); // malformed ids spend nothing
            const hour = Math.floor(now() / 3_600_000), untilHour = 3600 - (Math.floor(now() / 1000) % 3600), ipb = ipBucket(ip);
            const over = (error) => err(429, error, { 'retry-after': String(untilHour) });
            // The counters are split by what the id is, so that ids nobody issued can never use up what a real buyer needs:
            //   every well-formed id: this client's counter (an IPv4 address, or an IPv6 /64)
            //   an id this app issued, or one we already hold an order for: the app's confirm counter
            //   any other well-formed id: its own, smaller, app counter (and, further down, its own Stripe lookup budgets)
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
            const who = await resolveBearer(appId, bearer);
            if (who.state === 'error') return err(503, 'unavailable');
            const user = who.user; // an invalid token is simply "not signed in" here: an anonymous buyer may hold the session id
            const shape = (o, st) => ({ paid: true, state: 'paid', order: { itemId: o.itemId, quantity: o.quantity, amountCents: o.amountCents, currency: o.currency, status: 'paid', ...(st.refundedCents ? { refundedCents: st.refundedCents } : {}) } });
            // An order that belongs to a signed-in buyer is shown only to that buyer; an anonymous one to whoever holds the session id.
            const authorize = (ref) => (ref && (!user || user.id !== ref) ? err(user ? 403 : 401, user ? 'forbidden' : 'unauthorized') : null);
            const done = (order, st) => authorize(order.clientReferenceId) || { status: 200, body: st.paid ? shape(order, st) : { paid: false, state: st.state } };

            if (found) { const denied = authorize(found.clientReferenceId); if (denied) return denied; }

            const cacheKey = `${appId}:${sessionId}`, hit = stateCache.get(cacheKey);
            if (hit && now() - hit.at < lim.stateCacheMs && hit.state.state !== 'pending' && (!hit.order || !authorize(hit.order.clientReferenceId))) return done(hit.order || found || {}, hit.state);

            let key;
            try { key = await secretStore.get(appId, SECRET_KEY_NAME); } catch { return err(500, 'internal'); }
            if (!key) return { status: 200, body: { paid: false, state: 'pending' } }; // no key: nothing can be looked up, so nothing can be vouched for
            const mode = keyMode(key), idMode = MODE_OF_ID.exec(sessionId)?.[1];
            if (idMode && idMode !== mode) return { status: 200, body: { paid: false, state: 'unknown' } }; // a test-mode session while the key is live, or the reverse

            // Stripe lookups: ids this app issued (marked at checkout) or that we already hold an order for get the normal budget; any other
            // well-formed id gets a very small one, so random ids cannot use up what a real buyer needs.
            try {
                if (issued) {
                    if ((await limiterStore.incr(`paylook:${appId}:${sessionId}:${hour}`, 7200)) > lim.stripeLookupsPerSessionPerHour) return over('pay_rate_limited_session');
                    if ((await limiterStore.incr(`paylooka:${appId}:${hour}`, 7200)) > lim.stripeLookupsPerAppPerHour) return over('pay_rate_limited_hour');
                } else {
                    if ((await limiterStore.incr(`paylookxi:${appId}:${ipb}:${hour}`, 7200)) > lim.unissuedLookupsPerIpPerHour) return over('pay_rate_limited_ip');
                    if ((await limiterStore.incr(`paylookx:${appId}:${hour}`, 7200)) > lim.unissuedLookupsPerAppPerHour) return over('pay_rate_limited_hour');
                }
            } catch { return err(503, 'limiter_unavailable'); }
            const r = await retrieveCheckoutSession({ secretKey: key, id: sessionId, fetchImpl, expand: CONFIRM_EXPAND });
            if (!r.ok) return r.code === 'stripe_not_found' ? { status: 200, body: { paid: false, state: 'unknown' } } : err(STRIPE_STATUS[r.code] || 502, r.code);
            const sess = r.session;
            if ((sess.metadata || {}).vibe_app !== appId) return { status: 200, body: { paid: false, state: 'unknown' } }; // not a session this app created
            const order = orderFromSession(appId, sess);
            const st = sessionState(sess);
            if (!order) return { status: 200, body: { paid: false, state: st.state === 'expired' ? 'expired' : 'pending' } };
            if (!found) { try { await orderStore.record(order); } catch { return err(500, 'internal'); } }
            if (stateCache.size > 2000) stateCache.clear();
            stateCache.set(cacheKey, { at: now(), state: st, order });
            return done(found || order, st);
        },

        async orders({ appId, app, ip, bearer }) {
            if (!app.enabled) return err(403, 'app_disabled');
            const user = await bearerUser(appId, bearer).catch(() => null);
            if (!user) return err(401, 'unauthorized');
            const gate = await limiter.check({ appId, ip });
            if (!gate.ok) return err(GATE_STATUS[gate.reason] || 429, gate.reason, gate.retryAfterSec > 0 ? { 'retry-after': String(gate.retryAfterSec) } : undefined);
            let orders = await orderStore.listForUser({ appId, userId: user.id });
            if (verify) { // test-mode purchases stop counting once the app runs on a live key (and the reverse): the session id says which mode it was taken in
                let key; try { key = await secretStore.get(appId, SECRET_KEY_NAME); } catch { return err(500, 'internal'); }
                if (key) { const mode = keyMode(key); orders = orders.filter((o) => { const m = MODE_OF_ID.exec(o.sessionId)?.[1]; return !m || m === mode; }); }
            }
            return { status: 200, body: { orders } };
        },
    };
}
