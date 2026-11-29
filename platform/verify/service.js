// vibe.verify: email verification and general business-address finding for generated apps. Server side only: the paid providers
// (a verifier and a web search) are injected, no key ever reaches the page, and with no key or a provider outage the answer is
// {verdict:"unknown"} instead of an error, so an app is never blocked by this optional dependency.
//
// METERING ONLY. Nothing here charges anyone. Every call that does provider work writes one ledger row (project, kind, outcome,
// billable units, estimated cost, day); "billable" is 1 only for a find that came back with a verified ok address (the pricing study's
// "pay only on success"), and it is a number in a table, not a charge.
//
// Order of checks, cheapest and narrowest first, so a refused caller never costs a provider call:
//   app known and enabled -> creator verified (settings.unlocked) -> sign-in (find only) -> per-IP window -> per-user window ->
//   per-project request cap -> input -> suppression list -> provider available -> daily find cap -> monthly quota -> spend booking
//   (kill switch, report-mode budget) -> provider work -> ledger.
// Quota and cap counters are taken BEFORE the work and given back when the work produced nothing (a provider outage does not eat a quota).
import { normalizeEmail, hashAddress } from './address.js';
import { resolveQuotas, CAP_MESSAGES } from './quotas.js';
import { verdictFor } from './verdict.js';
import { createFinder, validateFindInput, MAX_VERIFIES_PER_FIND } from './finder.js';
import { ProviderError } from './providers.js';

const APP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOUR_TTL = 7200;
const DAY_TTL = 26 * 3600;
const MONTH_TTL = 35 * 86_400;
export const REPORT_OUTCOMES = Object.freeze(['bounced', 'complained', 'unsubscribed']);
export const LEDGER_OUTCOMES = Object.freeze(['ok', 'risky', 'invalid', 'unknown', 'not_found', 'suppressed', 'unavailable', 'provider_error']);

export function createVerifyService({ getConfig, verifier = null, searcher = null, crawler = null, resolve, store, limiterStore, appStore, masterKey, spend, now = () => Date.now(), log = () => {} }) {
    if (typeof masterKey !== 'string' || !/^[0-9a-f]{64}$/i.test(masterKey)) throw new Error('verify needs a 64 hex character master key');
    const day = () => new Date(now()).toISOString().slice(0, 10);
    const month = () => day().slice(0, 7);
    const hour = () => Math.floor(now() / 3_600_000);
    const untilNextHour = () => 3600 - (Math.floor(now() / 1000) % 3600);
    const untilNextDay = () => Math.ceil((Date.parse(`${day()}T00:00:00Z`) + 86_400_000 - now()) / 1000);
    const untilNextMonth = () => { const d = new Date(now()); return Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - now()) / 1000); };
    const refuse = (reason, retryAfterSec) => ({ ok: false, reason, retryAfterSec, message: CAP_MESSAGES[reason] });
    const unknown = (extra) => ({ ok: true, body: { verdict: 'unknown', ...extra } });
    const hashOf = (a) => { try { return hashAddress(masterKey, a); } catch { return null; } };
    const quietly = async (fn) => { try { return await fn(); } catch { return undefined; } };
    const give = (key, ttl) => quietly(() => limiterStore.add(key, -1, ttl));

    async function ledger(row) {
        try { await store.recordLedger({ day: day(), ...row }); } catch (e) { try { log(`[verify] ledger write failed code=${String(e?.code || 'error').slice(0, 20)}`); } catch { /* never throws */ } }
    }
    const noteProviderFailure = (e, where) => { try { log(`[verify] provider ${where} failed code=${e instanceof ProviderError ? e.code : 'error'}`); } catch { /* never throws */ } };
    const failReason = (e) => (e instanceof ProviderError && ['auth', 'credits'].includes(e.code) ? 'unavailable' : 'provider_error');

    /** Gate shared by every route. Returns { ok:true, quotas } or a refusal. */
    async function gate({ appId, kind, userId, ip, needUser }) {
        if (typeof appId !== 'string' || !APP_ID.test(appId)) return { ok: false, reason: 'unknown_app' };
        let settings;
        try {
            const app = await appStore.get(appId);
            if (!app) return { ok: false, reason: 'unknown_app' };
            if (!app.enabled || (await limiterStore.get(`kill:${appId}`))) return { ok: false, reason: 'app_disabled' };
            settings = await store.getSettings(appId);
        } catch { return { ok: false, reason: 'unavailable' }; }
        if (!settings?.unlocked) return { ok: false, reason: 'creator_not_verified' };   // keys unlock only for a verified creator
        if (needUser && !userId) return { ok: false, reason: 'unauthorized' };
        const c = getConfig();
        const quotas = resolveQuotas(c.quotas, settings.overrides);
        try {
            const isFind = kind === 'find';
            if (ip && (await limiterStore.incr(`verify:ih:${kind}:${appId}:${ip}:${hour()}`, HOUR_TTL)) > (isFind ? c.limits.ipFindPerHour : c.limits.ipEmailPerHour)) return refuse('verify_rate_limited_ip', untilNextHour());
            if (userId && (await limiterStore.incr(`verify:uh:${kind}:${appId}:${userId}:${hour()}`, HOUR_TTL)) > (isFind ? c.limits.userFindPerHour : c.limits.userEmailPerHour)) return refuse('verify_rate_limited_user', untilNextHour());
            if ((await limiterStore.incr(`verify:req:${appId}:${day()}`, DAY_TTL)) > quotas.requestsPerDay) return refuse('verify_request_cap', untilNextDay());
        } catch { return { ok: false, reason: 'unavailable' }; }
        return { ok: true, quotas, config: c };
    }

    async function email({ appId, userId = null, ip = '', address }) {
        const g = await gate({ appId, kind: 'email', userId, ip, needUser: false });
        if (!g.ok) return g;
        const a = normalizeEmail(address);
        if (!a) return { ok: true, body: { verdict: 'invalid', reason: 'bad_syntax' } };    // free, local, no provider call and no quota
        const h = hashOf(a);
        if (await quietly(() => store.isSuppressed(h))) {
            await ledger({ appId, kind: 'verify_email', outcome: 'suppressed', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: h });
            return { ok: true, body: { verdict: 'invalid', reason: 'suppressed' } };
        }
        if (!verifier) { await ledger({ appId, kind: 'verify_email', outcome: 'unavailable', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: null }); return unknown({ reason: 'unavailable' }); }
        const qKey = `verify:qm:${appId}:${month()}:email`;
        try { if ((await limiterStore.incr(qKey, MONTH_TTL)) > g.quotas.freeVerificationsPerMonth) { await give(qKey, MONTH_TTL); return refuse('verify_monthly_quota', untilNextMonth()); } } catch { return { ok: false, reason: 'unavailable' }; }
        const cost = g.config.costsMicros.verify;
        const booking = await spend.book({ kind: 'verify_email', micros: cost });
        if (!booking.ok) { await give(qKey, MONTH_TTL); return unknown({ reason: booking.reason === 'paused' ? 'paused' : 'unavailable' }); }
        let r;
        try { r = await verifier.verify(a); }
        catch (e) {
            noteProviderFailure(e, 'verify');
            await booking.adjust(0); await give(qKey, MONTH_TTL);
            await ledger({ appId, kind: 'verify_email', outcome: 'provider_error', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: null });
            return unknown({ reason: failReason(e) });
        }
        const v = verdictFor(r.result);
        await booking.adjust(cost);
        await ledger({ appId, kind: 'verify_email', outcome: v.verdict, billableUnits: 0, estCostMicros: cost, verifierCalls: 1, searchCalls: 0, addressHash: h });
        return { ok: true, body: v };
    }

    async function find({ appId, userId = null, ip = '', input }) {
        const g = await gate({ appId, kind: 'find', userId, ip, needUser: true });
        if (!g.ok) return g;
        const v = validateFindInput(input);
        if (!v.ok) return { ok: false, reason: 'invalid_input', detail: v.detail };
        const notFound = (extra) => ({ ok: true, body: { address: null, source_url: null, verdict: 'unknown', ...extra } });
        if (!verifier || !searcher || !crawler) { await ledger({ appId, kind: 'find', outcome: 'unavailable', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: null }); return notFound({ reason: 'unavailable' }); }
        const dKey = `verify:qd:${appId}:${day()}:find`; const mKey = `verify:qm:${appId}:${month()}:find`;
        const giveBack = async () => { await give(dKey, DAY_TTL); await give(mKey, MONTH_TTL); };
        try {
            if ((await limiterStore.incr(dKey, DAY_TTL)) > g.quotas.findsPerDay) { await give(dKey, DAY_TTL); return refuse('find_daily_cap', untilNextDay()); }
            if ((await limiterStore.incr(mKey, MONTH_TTL)) > g.quotas.freeFindsPerMonth) { await give(mKey, MONTH_TTL); await give(dKey, DAY_TTL); return refuse('find_monthly_quota', untilNextMonth()); }
        } catch { return { ok: false, reason: 'unavailable' }; }
        const { verify: vCost, search: sCost } = g.config.costsMicros;
        const worst = 2 * sCost + MAX_VERIFIES_PER_FIND * vCost;
        const booking = await spend.book({ kind: 'find', micros: worst });
        if (!booking.ok) { await giveBack(); return notFound({ reason: booking.reason === 'paused' ? 'paused' : 'unavailable' }); }
        const finder = createFinder({ searcher, verifier, crawler, resolve, isSuppressed: async (addr) => Boolean(await quietly(() => store.isSuppressed(hashOf(addr)))) });
        let r;
        try { r = await finder({ business: v.business, country: v.country, website: v.website }); }
        catch (e) {
            noteProviderFailure(e, 'find');
            await booking.adjust(0); await giveBack();
            await ledger({ appId, kind: 'find', outcome: 'provider_error', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: null });
            return notFound({ reason: failReason(e) });
        }
        const actual = r.calls.search * sCost + r.calls.verify * vCost;
        await booking.adjust(actual);
        if (r.calls.search + r.calls.verify === 0) await giveBack();            // nothing paid was used (for example the site could not be reached): no quota spent
        const outcome = r.verdict === 'unknown' && ['not_found', 'site_not_found', 'site_unreachable', 'no_general_address_published', 'blocked_host', 'invalid_input'].includes(r.reason) ? 'not_found' : r.verdict;
        await ledger({ appId, kind: 'find', outcome, billableUnits: r.verdict === 'ok' ? 1 : 0, estCostMicros: actual, verifierCalls: r.calls.verify, searchCalls: r.calls.search, addressHash: r.address ? hashOf(r.address) : null });
        return { ok: true, body: { address: r.address, source_url: r.source_url, verdict: r.verdict, reason: r.reason } };
    }

    // Bounce feedback from the app: only for an address THIS app checked in the last 90 days, so it cannot be used to poison the list
    // for addresses it never saw. Always answers { ok: true } for a well-formed report (no oracle on what is on the list).
    async function report({ appId, userId = null, ip = '', address, outcome }) {
        const g = await gate({ appId, kind: 'report', userId, ip, needUser: false });
        if (!g.ok) return g;
        const a = normalizeEmail(address);
        if (!a || !REPORT_OUTCOMES.includes(outcome)) return { ok: false, reason: 'invalid_input', detail: !a ? 'address' : 'outcome' };
        const h = hashOf(a);
        try {
            const since = new Date(now() - 90 * 86_400_000).toISOString().slice(0, 10);
            if (await store.hasLedger({ appId, addressHash: h, sinceDay: since })) await store.suppress({ addressHash: h, reason: outcome, appId });
        } catch { return { ok: false, reason: 'unavailable' }; }
        return { ok: true, body: { ok: true } };
    }

    /** Operator removal request (a business asked not to be found, or a hard bounce known outside the apps). Global. */
    async function suppress({ address, reason = 'operator', appId = null }) {
        const a = normalizeEmail(address); if (!a) return { ok: false, reason: 'invalid_input' };
        try { await store.suppress({ addressHash: hashOf(a), reason, appId }); } catch { return { ok: false, reason: 'unavailable' }; }
        return { ok: true };
    }

    /** For the admin screen: the project's settings and where it stands this month. Numbers only. */
    async function describe(appId) {
        const settings = (await store.getSettings(appId)) || { unlocked: false, overrides: {} };
        const c = getConfig();
        const q = async (k) => (await quietly(() => limiterStore.get(k))) ?? null;
        return { enabled: c.enabled, unlocked: Boolean(settings.unlocked), overrides: settings.overrides || {}, quotas: resolveQuotas(c.quotas, settings.overrides), thisMonth: { verifications: await q(`verify:qm:${appId}:${month()}:email`), finds: await q(`verify:qm:${appId}:${month()}:find`) }, today: { finds: await q(`verify:qd:${appId}:${day()}:find`), requests: await q(`verify:req:${appId}:${day()}`) }, providers: { verifier: Boolean(verifier), search: Boolean(searcher) } };
    }

    return { email, find, report, suppress, describe };
}
