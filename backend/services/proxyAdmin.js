// Client for the vibe-proxy admin API (platform/proxy-app/admin.js). Write-only for secret values: there is no method that reads one.
import { sanitizeDestructive } from '../lib/schemaDestructive.js';

export class ProxyAdminError extends Error {
    constructor(status, code) {
        super(`proxy admin request failed (${code})`);
        this.name = 'ProxyAdminError';
        this.status = status;
        this.code = code;
        this.destructive = []; // set on destructive_change_needs_confirmation: [{ kind, table, column? }], names only
    }
}

export function createProxyAdmin({ baseUrl, token, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
    const configured = typeof baseUrl === 'string' && /^https:\/\/[^/]+/.test(baseUrl) && typeof token === 'string' && token.length >= 32;
    const root = configured ? baseUrl.replace(/\/+$/, '') : '';
    const enc = encodeURIComponent;

    async function call(method, path, body) {
        if (!configured) throw new ProxyAdminError(0, 'not_configured');
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        let res;
        try {
            res = await fetchImpl(`${root}${path}`, {
                method,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
                redirect: 'manual',
                signal: ctrl.signal,
            });
        } catch (e) {
            throw new ProxyAdminError(0, e?.name === 'AbortError' ? 'timeout' : 'unreachable');
        } finally {
            clearTimeout(timer);
        }
        if (res.status >= 200 && res.status < 300) return res.status === 204 ? null : res.json().catch(() => null);
        let code = `http_${res.status}`;
        let destructive = [];
        try {
            const j = await res.json();
            if (typeof j?.error === 'string' && /^[a-z_]{1,40}$/.test(j.error)) code = j.error;
            if (code === 'destructive_change_needs_confirmation') destructive = sanitizeDestructive(j.destructive);
        } catch { /* keep the generic code */ }
        const err = new ProxyAdminError(res.status, code);
        err.destructive = destructive;
        throw err;
    }

    return {
        configured,
        registerApp: (appId, { manifest = null, domains = [], enabled = true } = {}) => call('PUT', `/admin/apps/${enc(appId)}`, { manifest, domains, enabled }),
        setSecret: (appId, name, value) => call('PUT', `/admin/apps/${enc(appId)}/secrets/${enc(name)}`, { value }),
        deleteSecret: (appId, name) => call('DELETE', `/admin/apps/${enc(appId)}/secrets/${enc(name)}`),
        ensureApp: (appId) => call('POST', `/admin/apps/${enc(appId)}/ensure`),
        setEnabled: (appId, enabled) => call('POST', `/admin/apps/${enc(appId)}/enabled`, { enabled: !!enabled }),
        setDomains: (appId, domains) => call('POST', `/admin/apps/${enc(appId)}/domains`, { domains }),
        // The app's maker (platform/auth/maker.js): their sign-in address, stored on the proxy only as a keyed hash; null removes it.
        setMaker: (appId, email) => call('POST', `/admin/apps/${enc(appId)}/maker`, { email: typeof email === 'string' ? email : null }),
        getApp: (appId) => call('GET', `/admin/apps/${enc(appId)}`),
        // Who made the app, for the per-maker AI budget (platform/vibe-proxy/makerBudget.js): the account id (never an email) and its tier.
        // Setting it moves every app of that account to the tier; null removes it.
        setOwner: (appId, owner, tier = 'free') => call('POST', `/admin/apps/${enc(appId)}/owner`, { owner: typeof owner === 'string' ? owner : null, tier }),
        // The "80% of today's AI budget" notices waiting to be sent to makers: [{ owner, day, spentMicros, budgetMicros }].
        makerAiWarnings: async () => (await call('GET', '/admin/maker-ai/warnings'))?.warnings || [],
        ackMakerAiWarning: (owner, day) => call('POST', '/admin/maker-ai/warnings/ack', { owner, day }),
        // Removes the app and what its end users stored (files, database, accounts, jobs). Rejects with unknown_app when it is not registered,
        // files_not_removed or storage_unavailable (nothing was dropped; safe to repeat).
        purgeApp: (appId) => call('DELETE', `/admin/apps/${enc(appId)}`),
        // The maker's dashboard (platform/data/adminData.js): tables with row counts, one page of rows of a viewable table, one row removed,
        // everything one person has removed (found through a row of an inbox table). Rows of owner and private tables are never returned.
        getData: (appId) => call('GET', `/admin/apps/${enc(appId)}/data`),
        getDataPage: (appId, table, { offset = 0, limit = 50, cut } = {}) => call('GET', `/admin/apps/${enc(appId)}/data/${enc(table)}?offset=${Number(offset) | 0}&limit=${Number(limit) | 0}${cut ? `&cut=${Number(cut) | 0}` : ''}`),
        deleteDataRow: (appId, table, id) => call('DELETE', `/admin/apps/${enc(appId)}/data/${enc(table)}?id=${enc(id)}`),
        deleteDataPerson: (appId, table, id) => call('DELETE', `/admin/apps/${enc(appId)}/data/_person?table=${enc(table)}&id=${enc(id)}`),
        setManifest: (appId, manifest) => call('POST', `/admin/apps/${enc(appId)}/manifest`, { manifest }),
        // Applies a vibe.schema.json spec to the app's own database. Resolves { version, applied }; rejects with code invalid_schema,
        // destructive_change_needs_confirmation (nothing changed), migration_failed or unknown_app. allowWiderAccess is the separate
        // confirmation for letting more people read an existing table.
        setSchema: (appId, spec, { allowDestructive = false, allowWiderAccess = false } = {}) => call('POST', `/admin/apps/${enc(appId)}/schema`, { spec, allowDestructive: allowDestructive === true, ...(allowWiderAccess === true ? { allowWiderAccess: true } : {}) }),
        // Dry run of setSchema with destructive changes planned as if confirmed. Writes nothing. Resolves { ok, statements, destructive }.
        planSchema: (appId, spec) => call('POST', `/admin/apps/${enc(appId)}/schema/plan`, { spec }),
        getSchema: (appId) => call('GET', `/admin/apps/${enc(appId)}/schema`),
        // Replaces the app's scheduled jobs with the contents of vibe.jobs.json ({ version?, jobs: [...] }, sent as is). Resolves
        // { jobs, warnings }; rejects with invalid_jobs (nothing changed), request_too_large, bad_app_manifest or unknown_app.
        setJobs: (appId, spec) => call('POST', `/admin/apps/${enc(appId)}/jobs`, spec),
        getJobs: (appId) => call('GET', `/admin/apps/${enc(appId)}/jobs`),
        copySecrets: (toAppId, fromAppId, { replace = false } = {}) => call('POST', `/admin/apps/${enc(toAppId)}/copy-secrets`, { from: fromAppId, replace }),
        // Per-app usage for the last `days` (1..30): { days: [{ day, byKind }], totals, limits, usage }, numbers only. Rejects with unknown_app or invalid_days.
        // Limits: { defaults, overrides, limits }. setLimits REPLACES the override set ({} clears it); rejects invalid_limits or unknown_app.
        getLimits: (appId) => call('GET', `/admin/apps/${enc(appId)}/limits`),
        setLimits: (appId, overrides) => call('POST', `/admin/apps/${enc(appId)}/limits`, { overrides }),
        // vibe.verify settings: GET -> { unlocked, overrides, quotas, ... }; setVerify({ unlocked?, overrides? }). 404 while the proxy has verify off.
        getVerify: (appId) => call('GET', `/admin/apps/${enc(appId)}/verify`),
        setVerify: (appId, settings) => call('POST', `/admin/apps/${enc(appId)}/verify`, settings),
        getUsage: (appId, days = 7) => call('GET', `/admin/apps/${enc(appId)}/usage?days=${enc(String(days))}`),
        // Stripe Connect (platform/pay/connect.js): the connected account an app sells through. Account id and status only, never a key.
        getStripeConnection: (appId) => call('GET', `/admin/apps/${enc(appId)}/stripe-connection`),
        setStripeConnection: (appId, { accountId, livemode, chargesEnabled = false, detailsSubmitted = false }) => call('PUT', `/admin/apps/${enc(appId)}/stripe-connection`, { accountId, livemode: !!livemode, chargesEnabled: !!chargesEnabled, detailsSubmitted: !!detailsSubmitted }),
        deleteStripeConnection: (appId) => call('DELETE', `/admin/apps/${enc(appId)}/stripe-connection`),
        listSecrets: async (appId) => (await call('GET', `/admin/apps/${enc(appId)}/secrets`))?.secrets ?? [],
    };
}
