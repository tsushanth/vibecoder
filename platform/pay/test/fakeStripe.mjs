// A strict local stand-in for the parts of Stripe that vibe.pay touches, used by the truth harness. No network, no key.
//
// What it models (from Stripe's published API behaviour, not from our own code):
//   POST /v1/checkout/sessions   form body, bearer key; rejects what Stripe rejects (unknown parameter, missing required parameter,
//                                bad currency or amount, recurring on a one-time item, a subscription without an interval, an unparseable
//                                success_url, over-long client_reference_id or metadata). Returns an open session with a hosted url.
//   GET  /v1/checkout/sessions/:id
//   the buyer's side:            pay(), cancel(), expire(), payDelayed() / settleDelayed()
//   events:                      event(type, session) + signHeader(): `t=...,v1=...,v0=...` over `${t}.${rawBody}` with the endpoint secret,
//                                every delivery attempt signed afresh (as Stripe does on a retry); roll() signs with two secrets (two v1)
//
// What it cannot model, and the harness therefore does not prove: Stripe's real validation of everything not listed above, 3-D Secure,
// real card decline codes, tax and address collection, regional payment-method availability, webhook delivery IPs and timing, the
// dashboard (where the creator copies the signing secret), and account state (restricted account, India export rules for INR).
import { createHmac, randomBytes } from 'node:crypto';

const CURRENCIES = new Set(['usd', 'eur', 'gbp', 'cad', 'aud', 'inr', 'jpy', 'brl', 'mxn', 'idr', 'try']);
// Stripe's smallest chargeable amount per currency, in minor units
const MIN = { usd: 50, eur: 50, gbp: 30, cad: 50, aud: 50, inr: 50, brl: 50, mxn: 1000, idr: 1000, try: 1000, jpy: 50 };
const KNOWN = new Set(['mode', 'success_url', 'cancel_url', 'client_reference_id', 'customer_email', 'line_items', 'metadata']);
const BAD_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const badRequest = (message, param) => new Response(JSON.stringify({ error: { type: 'invalid_request_error', message, param } }), { status: 400, headers: { 'content-type': 'application/json' } });
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_fake' } });

/** Parses Stripe's bracketed form encoding into nested objects (a[b][c]=1, items[0][x]=2). */
export function parseForm(body) {
    const root = {};
    for (const [k, v] of new URLSearchParams(body)) {
        const path = k.split(/\]\[|\[|\]/).filter((p) => p !== '');
        let o = root;
        path.forEach((p, i) => { if (i === path.length - 1) o[p] = v; else o = o[p] ??= {}; });
    }
    return root;
}

/** A session as Stripe returns it: the payment intent / subscription behind it are bare ids unless the caller expands them. */
function view(s, expand) {
    const out = JSON.parse(JSON.stringify(s));
    const paid = s.payment_status === 'paid';
    if (s.mode === 'payment') {
        out.payment_intent = paid ? `pi_${s.id.slice(-12)}` : null;
        if (paid && expand.includes('payment_intent.latest_charge')) out.payment_intent = { id: out.payment_intent, object: 'payment_intent', latest_charge: { id: `ch_${s.id.slice(-12)}`, object: 'charge', amount: s.amount_total, amount_refunded: s.refundedCents || 0, refunded: (s.refundedCents || 0) >= s.amount_total, disputed: !!s.disputed } };
    } else {
        out.subscription = paid ? `sub_${s.id.slice(-12)}` : null;
        if (paid && expand.includes('subscription')) out.subscription = { id: out.subscription, object: 'subscription', status: s.subscriptionStatus || 'active' };
    }
    return out;
}

export function createFakeStripe({ mode = 'test', now = () => Date.now() } = {}) {
    const sessions = new Map();
    const calls = [];
    let eventSeq = 0;
    const idemp = new Map();
    const api = {
        calls, sessions, failWith: null, // failWith: the next retrieve answers with this status (an outage)
        /** The fetch the platform is given for api.stripe.com. */
        async fetch(url, init = {}) {
            const u = new URL(String(url));
            const rec = { method: init.method || 'GET', path: u.pathname, headers: Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])), body: init.body };
            calls.push(rec);
            if (u.host !== 'api.stripe.com') return json(404, { error: { message: 'not stripe' } });
            const auth = /^Bearer (\S+)$/.exec(rec.headers.authorization || '')?.[1];
            if (!auth || !new RegExp(`^(sk|rk)_${mode}_`).test(auth)) return json(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } });
            if (init.redirect !== 'manual' && init.redirect !== undefined) return json(500, { error: { message: 'unexpected redirect mode' } });
            const m = /^\/v1\/checkout\/sessions(?:\/([^/]+))?$/.exec(u.pathname);
            if (!m) return json(404, { error: { type: 'invalid_request_error', message: 'Unrecognized request URL' } });
            if (rec.method === 'GET' && m[1]) {
                if (api.failWith) { const st = api.failWith; if (!(api.failCount > 1)) api.failWith = null; else api.failCount -= 1; return json(st, { error: { message: 'simulated outage' } }); }
                const s = sessions.get(decodeURIComponent(m[1]));
                return s ? json(200, view(s, u.searchParams.getAll('expand[]'))) : json(404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such checkout.session' } });
            }
            if (rec.method !== 'POST' || m[1]) return json(405, { error: { message: 'method not allowed' } });
            if (!/^application\/x-www-form-urlencoded/.test(rec.headers['content-type'] || '')) return badRequest('Content-Type must be application/x-www-form-urlencoded');
            const f = parseForm(String(rec.body ?? ''));
            for (const k of Object.keys(f)) if (!KNOWN.has(k)) return badRequest(`Received unknown parameter: ${k}`, k);
            if (f.mode !== 'payment' && f.mode !== 'subscription') return badRequest('Invalid mode', 'mode');
            for (const k of ['success_url', 'cancel_url']) {
                let ok = false; try { const x = new URL(f[k]); ok = x.protocol === 'https:' || x.protocol === 'http:'; } catch { /* not a url */ }
                if (!ok) return badRequest(`Not a valid URL`, k);
            }
            const li = f.line_items?.['0'];
            if (!li || Object.keys(f.line_items).length !== 1) return badRequest('Missing required param: line_items', 'line_items');
            if (!/^\d{1,6}$/.test(li.quantity ?? '') || Number(li.quantity) < 1) return badRequest('Invalid positive integer', 'line_items[0][quantity]');
            const pd = li.price_data;
            if (!pd) return badRequest('You must provide either price or price_data', 'line_items[0]');
            if (!/^[a-z]{3}$/.test(pd.currency ?? '') || !CURRENCIES.has(pd.currency)) return badRequest('Invalid currency', 'line_items[0][price_data][currency]');
            if (!/^\d{1,9}$/.test(pd.unit_amount ?? '')) return badRequest('Invalid integer', 'line_items[0][price_data][unit_amount]');
            if (Number(pd.unit_amount) < MIN[pd.currency]) return badRequest('Amount must be at least the minimum chargeable amount', 'line_items[0][price_data][unit_amount]');
            if (!pd.product_data?.name || pd.product_data.name.length > 250) return badRequest('Missing required param: product_data[name]', 'line_items[0][price_data][product_data][name]');
            if (f.mode === 'subscription' && !['day', 'week', 'month', 'year'].includes(pd.recurring?.interval)) return badRequest('A recurring interval is required in subscription mode', 'line_items[0][price_data][recurring]');
            if (f.mode === 'payment' && pd.recurring) return badRequest('You cannot set recurring in payment mode', 'line_items[0][price_data][recurring]');
            if (f.client_reference_id !== undefined && (!/^[A-Za-z0-9_-]{1,200}$/.test(f.client_reference_id))) return badRequest('Invalid client_reference_id', 'client_reference_id');
            if (f.customer_email !== undefined && !BAD_EMAIL.test(f.customer_email)) return badRequest('Invalid email address', 'customer_email');
            const meta = f.metadata || {};
            if (Object.keys(meta).length > 50 || Object.entries(meta).some(([k, v]) => k.length > 40 || v.length > 500)) return badRequest('Invalid metadata', 'metadata');
            const idk = rec.headers['idempotency-key'];
            if (idk && idemp.has(idk)) return json(200, idemp.get(idk));
            const id = `cs_${mode}_${randomBytes(24).toString('base64url').replace(/[-_]/g, 'x')}`;
            const total = Number(pd.unit_amount) * Number(li.quantity);
            const s = {
                id, object: 'checkout.session', livemode: mode === 'live', mode: f.mode, status: 'open', payment_status: 'unpaid', currency: pd.currency, amount_total: total,
                success_url: f.success_url, cancel_url: f.cancel_url, client_reference_id: f.client_reference_id ?? null, customer_email: f.customer_email ?? null,
                customer_details: null, metadata: meta, created: Math.floor(now() / 1000), url: `https://checkout.stripe.com/c/pay/${id}#fidkdWxOYHwnPyd1`,
                line_items_preview: { quantity: Number(li.quantity), name: pd.product_data.name, recurring: pd.recurring?.interval ?? null },
            };
            sessions.set(id, s);
            if (idk) idemp.set(idk, s);
            return json(200, s);
        },

        /** The buyer completes payment. Returns where Stripe sends their browser, and the event Stripe would send the webhook. */
        pay(id, { email = 'buyer@example.test', delayed = false } = {}) {
            const s = sessions.get(id); if (!s || s.status !== 'open') throw new Error('session is not open');
            s.status = 'complete'; s.payment_status = delayed ? 'unpaid' : 'paid';
            s.customer_details = { email: s.customer_email || email };
            return { redirect: s.success_url.replace('{CHECKOUT_SESSION_ID}', id), event: api.event('checkout.session.completed', s) };
        },
        /** A delayed payment method clears later. */
        settle(id) { const s = sessions.get(id); s.payment_status = 'paid'; return api.event('checkout.session.async_payment_succeeded', s); },
        cancel(id) { const s = sessions.get(id); return s.cancel_url; },
        /** After the payment: money goes back (all of it by default), a dispute is opened, a subscription changes status. */
        refund(id, cents) { const s = sessions.get(id); s.refundedCents = cents ?? s.amount_total; },
        dispute(id) { sessions.get(id).disputed = true; },
        setSubscription(id, status) { sessions.get(id).subscriptionStatus = status; },
        expire(id) { const s = sessions.get(id); s.status = 'expired'; return api.event('checkout.session.expired', s); },

        event(type, session, extra = {}) {
            return JSON.stringify({ id: `evt_${++eventSeq}_${randomBytes(6).toString('hex')}`, object: 'event', api_version: '2024-06-20', created: Math.floor(now() / 1000), livemode: mode === 'live', type, data: { object: JSON.parse(JSON.stringify(session)) }, ...extra });
        },
        /** One delivery attempt's Stripe-Signature header: t, then v1 for every secret, then the legacy v0 (test-mode events carry one). */
        signHeader(rawBody, secrets, { ts = Math.floor(now() / 1000), legacy = true } = {}) {
            const list = Array.isArray(secrets) ? secrets : [secrets];
            const v1 = list.map((sec) => `v1=${createHmac('sha256', sec).update(`${ts}.`).update(rawBody).digest('hex')}`);
            return [`t=${ts}`, ...v1, ...(legacy ? [`v0=${createHmac('sha256', list[0]).update(`${ts}.`).update(rawBody).digest('hex')}`] : [])].join(',');
        },
    };
    return api;
}
