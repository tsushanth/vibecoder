// vibe.verify: email verification and general business-address finding for generated apps. Server side only: the paid providers
// (a verifier and a web search) are injected, no key ever reaches the page, and with no key, an outage or a store problem the answer
// is {verdict:"unknown"} instead of an error, so an app is never blocked by this optional dependency.
//
// METERING ONLY. Nothing here charges anyone. Every call that does provider work writes one ledger row (project, kind, outcome,
// billable units, estimated cost, day). "Billable" is 1 only for a find that came back with a verified ok address; email checks are
// never billable. It is a number in a table, not a charge.
//
// Order of checks, cheapest and narrowest first, so a refused caller never costs a provider call:
//   app known and enabled -> creator verified (settings.unlocked) -> sign-in (find, report) -> per-IP window (per app, and across all apps)
//   -> per-user window -> per-project request cap -> input -> suppression -> provider available -> concurrency -> daily find cap ->
//   monthly quota -> spend booking (kill switch, daily ceiling) -> provider work (one deadline for a whole find) -> ledger.
// Quota counters are taken BEFORE the work and given back when the provider certainly did no billable work (auth, credits, 5xx, rate
// limit), and only a bounded number of times per project per day. A timeout or a half-finished find is never given back, and the
// spend booking always records the paid calls that really happened.
import { normalizeEmail, hashAddress } from './address.js';
import { resolveQuotas, CAP_MESSAGES } from './quotas.js';
import { verdictFor } from './verdict.js';
import { createFinder, validateFindInput, MAX_VERIFIES_PER_FIND } from './finder.js';
import { ProviderError, notBilled } from './providerKit.js';

const APP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOUR_TTL = 7200;
const DAY_TTL = 26 * 3600;
const MONTH_TTL = 35 * 86_400;
export const REPORT_OUTCOMES = Object.freeze(['bounced', 'complained', 'unsubscribed']);
export const LEDGER_OUTCOMES = Object.freeze(['ok', 'risky', 'invalid', 'unknown', 'not_found', 'suppressed', 'unavailable', 'provider_error']);
const NOT_FOUND_REASONS = ['not_found', 'site_not_found', 'site_unreachable', 'no_general_address_published', 'blocked_host', 'invalid_input'];

/** One key per address: IPv4 as is, IPv6 reduced to its /64 (a person usually controls the whole /64). */
export function ipKey(ip) {
    const s = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!s.includes(':')) return s;
    const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
    if (m) return m[1];
    const halves = s.split('::');
    const head = halves[0] ? halves[0].split(':') : [];
    const rest = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
    const groups = [...head, ...Array(Math.max(0, 8 - head.length - rest.length)).fill('0'), ...rest].slice(0, 8);
    return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`;
}

export function createVerifyService({ getConfig, verifier = null, searcher = null, crawler = null, resolve, store, limiterStore, appStore, masterKey, spend, now = () => Date.now(), log = () => {} }) {
    if (typeof masterKey !== 'string' || !/^[0-9a-f]{64}$/i.test(masterKey)) throw new Error('verify needs a 64 hex character master key');
    const day = () => new Date(now()).toISOString().slice(0, 10);
    const month = () => day().slice(0, 7);
    const hour = () => Math.floor(now() / 3_600_000);
    const untilNextHour = () => 3600 - (Math.floor(now() / 1000) % 3600);
    const untilNextDay = () => Math.ceil((Date.parse(`${day()}T00:00:00Z`) + 86_400_000 - now()) / 1000);
    const untilNextMonth = () => { const d = new Date(now()); return Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - now()) / 1000); };
    const refuse = (reason, retryAfterSec) => ({ ok: false, reason, retryAfterSec, message: CAP_MESSAGES[reason] });
    const unknownEmail = (extra) => ({ ok: true, body: { verdict: 'unknown', ...extra } });
    const unknownFind = (extra) => ({ ok: true, body: { address: null, source_url: null, verdict: 'unknown', ...extra } });
    const hashOf = (a) => { try { return hashAddress(masterKey, a); } catch { return null; } };
    const quietly = async (fn) => { try { return await fn(); } catch { return undefined; } };
    const give = (key, ttl) => quietly(() => limiterStore.add(key, -1, ttl));
    let findsRunning = 0;

    async function ledger(row) {
        try { await store.recordLedger({ day: day(), ...row }); } catch (e) { try { log(`[verify] ledger write failed code=${String(e?.code || 'error').slice(0, 20)}`); } catch { /* never throws */ } }
    }
    const noteProviderFailure = (e, where) => { try { log(`[verify] provider ${where} failed code=${e instanceof ProviderError ? e.code : 'error'}`); } catch { /* never throws */ } };
    const failReason = (e) => (e instanceof ProviderError && ['auth', 'credits'].includes(e.code) ? 'unavailable' : 'provider_error');
    /** A unit may be given back only when the provider certainly did no billable work, and only a few times per project per day. */
    async function mayRefund(appId, e) {
        if (!notBilled(e)) return false;
        const cap = getConfig().limits.refundsPerDay;
        try { return (await limiterStore.incr(`verify:rf:${appId}:${day()}`, DAY_TTL)) <= cap; } catch { return false; }
    }
    const isSuppressed = async (appId, h) => (h ? Boolean(await quietly(() => store.isSuppressed(h))) : false) || (h ? Boolean(await quietly(() => store.isSuppressedForApp({ appId, addressHash: h }))) : false);

    /** Gate shared by every route. Returns { ok:true, quotas, config } or a refusal. `unavailable` means "our own store failed": callers answer unknown. */
    async function gate({ appId, kind, userId, ip, needUser }) {
        if (typeof appId !== 'string' || !APP_ID.test(appId)) return { ok: false, reason: 'unknown_app' };
        let settings;
        try {
            const app = await appStore.get(appId);
            if (!app) return { ok: false, reason: 'unknown_app' };
            if (!app.enabled || (await limiterStore.get(`kill:${appId}`))) return { ok: false, reason: 'app_disabled' };
            settings = await store.getSettings(appId);
        } catch { return { ok: false, reason: 'unavailable' }; }
        if (!settings?.unlocked) return { ok: false, reason: 'creator_not_verified' };   // keys unlock only for a verified creator's app that uses it
        if (needUser && !userId) return { ok: false, reason: 'unauthorized' };
        const c = getConfig();
        const quotas = resolveQuotas(c.quotas, settings.overrides);
        try {
            const isFind = kind === 'find'; const ik = ipKey(ip);
            if (ik && (await limiterStore.incr(`verify:ih:${kind}:${appId}:${ik}:${hour()}`, HOUR_TTL)) > (isFind ? c.limits.ipFindPerHour : c.limits.ipEmailPerHour)) return refuse('verify_rate_limited_ip', untilNextHour());
            if (ik && (await limiterStore.incr(`verify:ig:${ik}:${hour()}`, HOUR_TTL)) > c.limits.ipGlobalPerHour) return refuse('verify_rate_limited_ip', untilNextHour());   // all apps together
            if (userId && (await limiterStore.incr(`verify:uh:${kind}:${appId}:${userId}:${hour()}`, HOUR_TTL)) > (isFind ? c.limits.userFindPerHour : c.limits.userEmailPerHour)) return refuse('verify_rate_limited_user', untilNextHour());
            if ((await limiterStore.incr(`verify:req:${appId}:${day()}`, DAY_TTL)) > quotas.requestsPerDay) return refuse('verify_request_cap', untilNextDay());
        } catch { return { ok: false, reason: 'unavailable' }; }
        return { ok: true, quotas, config: c };
    }

    async function email({ appId, userId = null, ip = '', address }) {
        const g = await gate({ appId, kind: 'email', userId, ip, needUser: false });
        if (!g.ok) return g.reason === 'unavailable' ? unknownEmail({ reason: 'unavailable' }) : g;
        const a = normalizeEmail(address);
        if (!a) return { ok: true, body: { verdict: 'invalid', reason: 'bad_syntax' } };    // free, local, no provider call and no quota
        const h = hashOf(a);
        const own = h ? Boolean(await quietly(() => store.isSuppressedForApp({ appId, addressHash: h }))) : false;
        const platform = !own && h ? Boolean(await quietly(() => store.isSuppressed(h))) : false;
        if (own || platform) {
            await ledger({ appId, kind: 'verify_email', outcome: 'suppressed', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: h });
            // the project's own report says why; the platform list answers like any dead mailbox, so it cannot be used to read the list
            return { ok: true, body: own ? { verdict: 'invalid', reason: 'suppressed' } : { verdict: 'invalid', reason: 'mailbox_not_found' } };
        }
        if (!verifier) { await ledger({ appId, kind: 'verify_email', outcome: 'unavailable', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: null }); return unknownEmail({ reason: 'unavailable' }); }
        const qKey = `verify:qm:${appId}:${month()}:email`;
        try { if ((await limiterStore.incr(qKey, MONTH_TTL)) > g.quotas.freeVerificationsPerMonth) { await give(qKey, MONTH_TTL); return refuse('verify_monthly_quota', untilNextMonth()); } } catch { return unknownEmail({ reason: 'unavailable' }); }
        const cost = g.config.costsMicros.verify;
        const booking = await spend.book({ kind: 'verify_email', micros: cost });
        if (!booking.ok) { await give(qKey, MONTH_TTL); return unknownEmail({ reason: booking.reason === 'paused' ? 'paused' : 'unavailable' }); }
        let r;
        try { r = await verifier.verify(a); }
        catch (e) {
            noteProviderFailure(e, 'verify');
            const refund = await mayRefund(appId, e);
            await booking.adjust(refund ? 0 : cost);                      // an unrefunded failure (a timeout) may have been billed: it stays booked
            if (refund) await give(qKey, MONTH_TTL);
            await ledger({ appId, kind: 'verify_email', outcome: 'provider_error', billableUnits: 0, estCostMicros: refund ? 0 : cost, verifierCalls: refund ? 0 : 1, searchCalls: 0, addressHash: null });
            return unknownEmail({ reason: failReason(e) });
        }
        const v = verdictFor(r.result);
        await booking.adjust(cost);
        await ledger({ appId, kind: 'verify_email', outcome: v.verdict, billableUnits: 0, estCostMicros: cost, verifierCalls: 1, searchCalls: 0, addressHash: h });
        return { ok: true, body: v };
    }

    async function find({ appId, userId = null, ip = '', input }) {
        const g = await gate({ appId, kind: 'find', userId, ip, needUser: true });
        if (!g.ok) return g.reason === 'unavailable' ? unknownFind({ reason: 'unavailable' }) : g;
        const v = validateFindInput(input);
        if (!v.ok) return { ok: false, reason: 'invalid_input', detail: v.detail };
        if (!verifier || !searcher || !crawler) { await ledger({ appId, kind: 'find', outcome: 'unavailable', billableUnits: 0, estCostMicros: 0, verifierCalls: 0, searchCalls: 0, addressHash: null }); return unknownFind({ reason: 'unavailable' }); }
        // The cap is a real cap: the check and the reservation happen in the same synchronous step (no await between them), and the slot
        // is released in a finally that covers everything after it, so no interleaving of simultaneous finds can pass the limit.
        if (findsRunning >= g.config.maxConcurrentFinds) return unknownFind({ reason: 'busy' });
        findsRunning += 1;
        try {
        const dKey = `verify:qd:${appId}:${day()}:find`; const mKey = `verify:qm:${appId}:${month()}:find`;
        const giveBack = async () => { await give(dKey, DAY_TTL); await give(mKey, MONTH_TTL); };
        try {
            if ((await limiterStore.incr(dKey, DAY_TTL)) > g.quotas.findsPerDay) { await give(dKey, DAY_TTL); return refuse('find_daily_cap', untilNextDay()); }
            if ((await limiterStore.incr(mKey, MONTH_TTL)) > g.quotas.freeFindsPerMonth) { await give(mKey, MONTH_TTL); await give(dKey, DAY_TTL); return refuse('find_monthly_quota', untilNextMonth()); }
        } catch { return unknownFind({ reason: 'unavailable' }); }
        const { verify: vCost, search: sCost } = g.config.costsMicros;
        const worst = 2 * sCost + MAX_VERIFIES_PER_FIND * vCost;
        const booking = await spend.book({ kind: 'find', micros: worst });
        if (!booking.ok) { await giveBack(); return unknownFind({ reason: booking.reason === 'paused' ? 'paused' : 'unavailable' }); }
        const finder = createFinder({ searcher, verifier, crawler, resolve, isSuppressed: (addr) => isSuppressed(appId, hashOf(addr)) });
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), g.config.findDeadlineMs);
        let r;
        try { r = await finder({ business: v.business, country: v.country, website: v.website }, { signal: ctrl.signal }); }
        catch (e) {
            noteProviderFailure(e, 'find');
            // what really happened: every attempted call counts, except the failing one when the provider certainly did not do its work
            const c = e?.calls || { search: 0, verify: 0 }; const free = notBilled(e) ? e.failedCall : null;
            const searches = c.search - (free === 'search' ? 1 : 0); const verifies = c.verify - (free === 'verify' ? 1 : 0);
            const actual = Math.max(0, searches) * sCost + Math.max(0, verifies) * vCost;
            await booking.adjust(actual);
            if (actual === 0 && (await mayRefund(appId, e))) await giveBack();
            await ledger({ appId, kind: 'find', outcome: 'provider_error', billableUnits: 0, estCostMicros: actual, verifierCalls: Math.max(0, verifies), searchCalls: Math.max(0, searches), addressHash: null });
            return unknownFind({ reason: failReason(e) });
        } finally { clearTimeout(timer); }
        const actual = r.calls.search * sCost + r.calls.verify * vCost;
        await booking.adjust(actual);
        if (r.calls.search + r.calls.verify === 0) await giveBack();            // nothing paid was used (for example the site could not be reached): no quota spent
        const outcome = r.verdict === 'unknown' && NOT_FOUND_REASONS.includes(r.reason) ? 'not_found' : r.verdict;
        await ledger({ appId, kind: 'find', outcome, billableUnits: r.verdict === 'ok' ? 1 : 0, estCostMicros: actual, verifierCalls: r.calls.verify, searchCalls: r.calls.search, addressHash: r.address ? hashOf(r.address) : null });
        return { ok: true, body: { address: r.address, source_url: r.source_url, verdict: r.verdict, reason: r.reason } };
        } finally { findsRunning -= 1; }
    }

    // Bounce feedback. A signed-in end user may report ONLY the address they are registered with in this app ("this address bounces" or
    // "stop using it"); it then changes that project's own answers for that address. Reports about any other address are accepted and
    // ignored (the answer is the same, so nothing can be probed), which means an end user cannot make an app treat somebody else's address
    // as dead by checking it and reporting it. Bounces of other people's addresses are a platform signal (mail bounce data, or the operator
    // through the admin API), never a user report. The platform-wide list is written only by the operator.
    async function report({ appId, userId = null, ip = '', address, outcome }) {
        const g = await gate({ appId, kind: 'report', userId, ip, needUser: true });
        if (!g.ok) return g;
        const a = normalizeEmail(address);
        if (!a || !REPORT_OUTCOMES.includes(outcome)) return { ok: false, reason: 'invalid_input', detail: !a ? 'address' : 'outcome' };
        const h = hashOf(a);
        try {
            const own = normalizeEmail(await store.endUserEmail({ appId, userId }));
            if (own && hashOf(own) === h) await store.suppressForApp({ appId, addressHash: h, reason: outcome });
        } catch { return { ok: false, reason: 'unavailable' }; }
        return { ok: true, body: { ok: true } };
    }

    /** Operator removal request (a business asked not to be found, or a hard bounce known from provider data). Platform-wide. */
    async function suppress({ address, reason = 'operator', appId = null }) {
        const a = normalizeEmail(address); if (!a) return { ok: false, reason: 'invalid_input' };
        try { await store.suppress({ addressHash: hashOf(a), reason, appId }); } catch { return { ok: false, reason: 'unavailable' }; }
        return { ok: true };
    }

    /** For the admin screen: the project's settings and where it stands this month. Numbers only. */
    async function describe(appId) {
        const settings = (await store.getSettings(appId)) || { unlocked: false, declared: false, overrides: {} };
        const c = getConfig();
        const q = async (k) => (await quietly(() => limiterStore.get(k))) ?? null;
        return { enabled: c.enabled, unlocked: Boolean(settings.unlocked), declared: Boolean(settings.declared), overrides: settings.overrides || {}, quotas: resolveQuotas(c.quotas, settings.overrides), thisMonth: { verifications: await q(`verify:qm:${appId}:${month()}:email`), finds: await q(`verify:qm:${appId}:${month()}:find`) }, today: { finds: await q(`verify:qd:${appId}:${day()}:find`), requests: await q(`verify:req:${appId}:${day()}`) }, providers: { verifier: Boolean(verifier), search: Boolean(searcher) } };
    }

    return { email, find, report, suppress, describe };
}
