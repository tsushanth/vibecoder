// Admin handlers for vibe.verify, called by proxy-app/admin.js after the admin bearer token has been checked.
//   GET  /admin/apps/:app/verify                 -> settings, resolved quotas, this month's counters, which providers are configured
//   POST /admin/apps/:app/verify                 -> { declared?: boolean, unlocked?: boolean, overrides?: {quota: integer} }  (the backend sets declared when the
//                                                   deployed app uses vibe.verify and unlocked when its creator is also verified)
//   GET  /admin/apps/:app/verify/ledger?days=N   -> metering rollup by kind and outcome (numbers only)
//   POST /admin/apps/:app/verify/suppress        -> { address, reason? } add an address to the platform-wide suppression list
// { appId, name, method, query, readBody } in, { status, body } out. Never returns an address, a hash or a key.
import { validateQuotaOverrides } from './quotas.js';

export const VERIFY_BODY_LIMIT = 2048;
const json = (status, body) => ({ status, body });
const SUPPRESS_REASONS = ['bounced', 'complained', 'unsubscribed', 'operator'];

export function createVerifyAdmin({ svc, store, appStore, now = () => Date.now() }) {
    return async function handleVerify({ appId, name, method, query, readBody }) {
        if (!(await appStore.get(appId))) return json(404, { error: 'unknown_app' });
        if (name === undefined) {
            if (method === 'GET') return json(200, await svc.describe(appId));
            if (method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await readBody(VERIFY_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const { unlocked, declared, overrides } = body.value;
            if (unlocked !== undefined && typeof unlocked !== 'boolean') return json(400, { error: 'invalid_unlocked' });
            if (declared !== undefined && typeof declared !== 'boolean') return json(400, { error: 'invalid_declared' });
            let ov;
            if (overrides !== undefined) {
                const v = validateQuotaOverrides(overrides);
                if (!v.ok) return json(400, { error: 'invalid_quotas', problems: v.errors });
                ov = v.overrides;
            }
            if (unlocked === undefined && declared === undefined && ov === undefined) return json(400, { error: 'nothing_to_set' });
            if (!(await store.setSettings(appId, { unlocked, declared, overrides: ov }))) return json(404, { error: 'unknown_app' });
            return json(200, await svc.describe(appId));
        }
        if (name === 'ledger') {
            if (method !== 'GET') return json(405, { error: 'method_not_allowed' });
            const raw = query?.get('days');
            const days = raw === null || raw === undefined ? 30 : /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
            if (!Number.isInteger(days) || days < 1 || days > 90) return json(400, { error: 'invalid_days' });
            const toDay = new Date(now()).toISOString().slice(0, 10);
            const fromDay = new Date(now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
            return json(200, { fromDay, toDay, rows: await store.ledgerSummary(appId, { fromDay, toDay }) });
        }
        if (name === 'suppress') {
            if (method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await readBody(VERIFY_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const reason = body.value.reason === undefined ? 'operator' : body.value.reason;
            if (!SUPPRESS_REASONS.includes(reason)) return json(400, { error: 'invalid_reason' });
            const r = await svc.suppress({ address: body.value.address, reason, appId });
            return r.ok ? json(200, { ok: true }) : json(r.reason === 'invalid_input' ? 400 : 503, { error: r.reason });
        }
        return json(404, { error: 'not_found' });
    };
}
