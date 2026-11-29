// Fakes for every provider and store vibe.verify uses. No test in this folder opens a socket, reads a key or calls a vendor.
// Domains are example.com / *.test and addresses are @example.com only (the repo is public).
import { memoryStore } from '../../vibe-proxy/limits.js';
import { ProviderError } from '../providers.js';

export const MK = 'ab'.repeat(32);
export const publicResolve = async () => ['203.0.113.10'];
export { memoryStore, ProviderError };

export function fakeClock(start = Date.UTC(2026, 10, 29, 10, 0, 0)) {
    let t = start;
    return { now: () => t, advance: (ms) => { t += ms; }, set: (v) => { t = v; } };
}

export function fakeAppStore(apps = { 'app-a': { enabled: true, domains: [] }, 'app-b': { enabled: true, domains: [] }, 'app-off': { enabled: false, domains: [] } }) {
    return { get: async (id) => (Object.hasOwn(apps, id) ? { appId: id, manifest: null, ...apps[id] } : null) };
}

/** In-memory stand-in for verify/pgStore.js with the same method names. */
export function fakeVerifyStore({ unlocked = ['app-a', 'app-b'] } = {}) {
    const settings = new Map(unlocked.map((a) => [a, { unlocked: true, declared: true, overrides: {} }]));
    const ledger = []; const suppressed = new Map(); const appSuppressed = new Map();
    return {
        settings, ledger, suppressed, appSuppressed, failing: false,
        async getSettings(appId) { if (this.failing) throw new Error('db down'); return settings.get(appId) ?? null; },
        async setSettings(appId, { unlocked: u, declared, overrides }) { const cur = settings.get(appId) ?? { unlocked: false, declared: false, overrides: {} }; settings.set(appId, { unlocked: u ?? cur.unlocked, declared: declared ?? cur.declared, overrides: overrides ?? cur.overrides }); return true; },
        async recordLedger(row) { if (this.failing) throw new Error('db down'); ledger.push({ ...row }); },
        async isSuppressed(h) { return h ? suppressed.has(h) : false; },
        async suppress({ addressHash, reason, appId }) { if (addressHash && !suppressed.has(addressHash)) suppressed.set(addressHash, { reason, appId }); },
        async suppressForApp({ appId, addressHash, reason }) { if (addressHash) appSuppressed.set(`${appId}|${addressHash}`, reason); },
        async isSuppressedForApp({ appId, addressHash }) { return addressHash ? appSuppressed.has(`${appId}|${addressHash}`) : false; },
        async hasLedger({ appId, addressHash, sinceDay }) { return ledger.some((r) => r.appId === appId && r.addressHash === addressHash && r.day >= sinceDay); },
        async ledgerSummary(appId) { return ledger.filter((r) => r.appId === appId).map((r) => ({ kind: r.kind, outcome: r.outcome, calls: 1, billableUnits: r.billableUnits, estCostMicros: r.estCostMicros })); },
    };
}

/** map: address -> raw result ('ok', 'catch_all', ...) or an Error to throw. Unknown addresses answer `dflt`. */
export function fakeVerifier(map = {}, dflt = 'ok') {
    const calls = [];
    return { name: 'fake-verifier', calls, async verify(address) { calls.push(address); const r = Object.hasOwn(map, address) ? map[address] : dflt; if (r instanceof Error) throw r; return { result: r }; } };
}

/** handler({ query, includeDomains, withText }) -> results array (or throws). */
export function fakeSearcher(handler = () => []) {
    const calls = [];
    return { name: 'fake-search', calls, async search(args) { calls.push(args); const r = await handler(args); if (r instanceof Error) throw r; return r; } };
}

/**
 * Fake fetch over a route table: url -> { status, body, headers } | Error. Unlisted URLs answer 404. Records { url, at, init }.
 * `clock` (optional) stamps each request so pacing can be asserted.
 */
export function fakeFetch(routes = {}, clock = null) {
    const log = [];
    const fn = async (url, init) => {
        log.push({ url: String(url), at: clock ? clock.now() : Date.now(), init });
        const r = routes[String(url)];
        if (r instanceof Error) throw r;
        if (!r) return new Response('not found', { status: 404 });
        return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': 'text/html', ...(r.headers || {}) } });
    };
    fn.log = log;
    return fn;
}

export const html = (inner) => `<!doctype html><html><head><title>t</title></head><body>${inner}</body></html>`;
