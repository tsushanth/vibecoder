// Stripe Connect (Standard accounts, direct charges). The creator connects their own Stripe account once; VibeBuild keeps only
// the connected account id (platform.stripe_connections) and creates Checkout Sessions ON that account with the PLATFORM key and
// the Stripe-Account header. Every connected account's events arrive at ONE platform Connect webhook endpoint
// (POST /stripe/connect/webhook), signed with STRIPE_CONNECT_WEBHOOK_SECRET, and are routed to the app's orders here.
// The Stripe account is shared with other products: anything that does not name a connection this proxy holds is acknowledged
// and ignored (200), so Stripe never retries it and nothing is written.
import { verifyStripeSignature } from './stripe.js';
import { recordPaidSession } from './service.js';

export const CONNECT_WEBHOOK_PATH = '/stripe/connect/webhook';
const ACCOUNT = /^acct_[A-Za-z0-9]{1,64}$/;
const APP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PAID = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);

export const validAccountId = (s) => typeof s === 'string' && ACCOUNT.test(s);

/** Postgres store for connections. get() returns null or { accountId, livemode, chargesEnabled, detailsSubmitted }. */
export function createConnectStore({ pool }) {
    const row = (r) => (r ? { accountId: r.account_id, livemode: r.livemode, chargesEnabled: r.charges_enabled, detailsSubmitted: r.details_submitted } : null);
    return {
        async get(appId) {
            return row((await pool.query('select account_id, livemode, charges_enabled, details_submitted from platform.stripe_connections where app_id = $1', [appId])).rows[0]);
        },
        async set(appId, { accountId, livemode, chargesEnabled = false, detailsSubmitted = false }) {
            await pool.query(
                `insert into platform.stripe_connections (app_id, account_id, livemode, charges_enabled, details_submitted) values ($1, $2, $3, $4, $5)
                 on conflict (app_id) do update set account_id = excluded.account_id, livemode = excluded.livemode,
                   charges_enabled = excluded.charges_enabled, details_submitted = excluded.details_submitted, updated_at = now()`,
                [appId, accountId, livemode, chargesEnabled, detailsSubmitted],
            );
        },
        async delete(appId) { return (await pool.query('delete from platform.stripe_connections where app_id = $1', [appId])).rowCount; },
        /** Status from Stripe's account.updated for every app on this account; returns how many rows changed. */
        async updateAccount(accountId, { chargesEnabled, detailsSubmitted }) {
            return (await pool.query('update platform.stripe_connections set charges_enabled = $2, details_submitted = $3, updated_at = now() where account_id = $1', [accountId, chargesEnabled, detailsSubmitted])).rowCount;
        },
        /** The creator revoked VibeBuild in their Stripe dashboard: forget the account everywhere. */
        async deleteAccount(accountId) { return (await pool.query('delete from platform.stripe_connections where account_id = $1', [accountId])).rowCount; },
        /** Copies the source app's connection to another app (or removes the destination's when `replace` and the source has none). */
        async copy(fromAppId, toAppId, { replace = false } = {}) {
            const c = await this.get(fromAppId);
            if (c) { await this.set(toAppId, c); return 1; }
            if (replace) await this.delete(toAppId);
            return 0;
        },
    };
}

/** The platform Connect webhook. Resolves { status, body }. */
export function createConnectWebhook({ webhookSecret, connectStore, orderStore, limiterStore, now = () => Date.now(), perIpPerMin = 600, log = () => {} }) {
    const ack = (extra = {}) => ({ status: 200, body: { received: true, ...extra } });
    return async function handle({ ip, rawBody, signature }) {
        try {
            if ((await limiterStore.incr(`connhook:${ip}:${Math.floor(now() / 60_000)}`, 120)) > perIpPerMin) return { status: 429, body: { error: 'rate_limited_ip' }, headers: { 'retry-after': '60' } };
        } catch { return { status: 503, body: { error: 'limiter_unavailable' } }; }
        if (!webhookSecret) return { status: 503, body: { error: 'webhook_not_configured' } };
        const v = verifyStripeSignature({ rawBody, header: signature, secret: webhookSecret, nowSec: Math.floor(now() / 1000) });
        if (!v.ok) return { status: 400, body: { error: 'bad_signature' } };
        let event;
        try { event = JSON.parse(rawBody.toString('utf8')); } catch { return { status: 400, body: { error: 'bad_payload' } }; }
        const account = event?.account;
        // Not a Connect event (the shared account's own events), or not one of ours: acknowledged, nothing written.
        if (!event || typeof event.type !== 'string' || !validAccountId(account)) return ack({ ignored: true });

        if (event.type === 'account.application.deauthorized') {
            const n = await connectStore.deleteAccount(account);
            if (n) log(JSON.stringify({ ts: new Date().toISOString(), event: 'stripe_connect_deauthorized', apps: n }));
            return ack(n ? { disconnected: n } : { ignored: true });
        }
        if (event.type === 'account.updated') {
            const a = event.data?.object;
            if (!a || a.id !== account) return ack({ ignored: true });
            const n = await connectStore.updateAccount(account, { chargesEnabled: a.charges_enabled === true, detailsSubmitted: a.details_submitted === true });
            return ack(n ? { updated: n } : { ignored: true });
        }
        if (PAID.has(event.type)) {
            const s = event.data?.object;
            const appId = s?.metadata?.vibe_app;
            if (!s || s.object !== 'checkout.session' || typeof appId !== 'string' || !APP_ID.test(appId)) return ack({ ignored: true });
            // The session must come from the account this app is connected to right now: no other account can write its orders.
            const c = await connectStore.get(appId);
            if (!c || c.accountId !== account) return ack({ ignored: true });
            const r = await recordPaidSession({ appId, session: s, orderStore });
            return r ? ack({ duplicate: !r.created }) : ack({ ignored: true });
        }
        return ack({ ignored: true });
    };
}
