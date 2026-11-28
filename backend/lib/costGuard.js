// Cost guard for every route that spends money: model calls (generate, retry, tweak, plan, suggest-ideas) and build-server work
// (APK export, save, fork). It answers three questions before a request is allowed to spend:
//
//   1. Is spending switched off?            kill switch (env, always on, fails closed on any unrecognised value)
//   2. Is this network / this person at a cap?   per-IP and per-user windows (in memory, per machine)
//   3. Is there money left today?           ONE global daily budget for the whole product, booked in the database
//
// The budget follows the Audexa radio budget pattern: a ceiling that lives in code (HARD_CEILING_USD) and that the environment can
// only LOWER; booked prices that the environment can only RAISE above a floor; the counters in the database so the ceiling holds
// across restarts and machines; fails CLOSED when the store cannot be read or written (in enforce mode); alerts at 80% and at the
// ceiling; and no in-memory store outside the test runner.
//
// Modes (read on every request):
//   COST_GUARD_MODE      off | report | enforce   default enforce. IP and per-user caps. Unrecognised value = enforce.
//   VIBEBUILD_BUDGET_MODE off | report | enforce  default report (books and counts, never refuses) until migration
//                         20261128000000_vibebuild_spend_budget.sql is applied and checked; unrecognised value = enforce.
//   VIBEBUILD_KILL_SWITCH unset/0/false/off/no = running; ANY other value = every costed route answers 503.
//
// Identity is NOT decided here: lib/generateAuth.js (token / internal signature) and lib/actAs.js do that. This module only counts
// and limits, keyed on the identity those return, never on a userId that came from a request body without proof.
import { createWindowLimiter } from './rateWindow.js';
import { reportFailure } from './failureReporter.js';

export const HARD_CEILING_USD = 10;                 // most the product books per UTC day; VIBEBUILD_DAILY_BUDGET_USD can only lower it
export const USD_MICRO = 1_000_000;
export const toMicro = (usd) => Math.round(usd * USD_MICRO);
/** List prices booked per call, in USD. Worst case, not average (Luna path about 0.01, Sonnet about 0.10). The environment can only raise them. */
export const PRICE_FLOOR_USD = Object.freeze({ generate: 0.05, retry: 0.05, tweak: 0.03, plan: 0.004, ideas: 0.004 });
export const BUDGETED = Object.freeze(Object.keys(PRICE_FLOOR_USD));

const MODES = ['off', 'report', 'enforce'];
const KILL_OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);
const WINDOW_MS = 60 * 60 * 1000;

// Which IP bucket a kind belongs to, and the per-person hourly cap of each kind (before env clamping).
const GROUP = { generate: 'build', retry: 'build', tweak: 'build', plan: 'llm', ideas: 'llm', apk: 'heavy', save: 'heavy', fork: 'heavy' };
const USER_HOURLY = { generate: 30, retry: 30, tweak: 60, plan: 20, apk: 20, save: 60, fork: 30 }; // ideas: IP only
export const KINDS = Object.freeze(Object.keys(GROUP));

function modeOf(raw, dflt) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) return dflt;
    return MODES.includes(v) ? v : 'enforce'; // a typo must never switch protection off
}

/** Integer from env inside [min, max]; unset or unreadable = the default. */
function intOf(raw, dflt, min, max) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
    const n = Number(raw);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, Math.floor(n)));
}
function usdOf(raw, dflt, min, max) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
    const n = Number(raw);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, n));
}

export const killSwitchOn = (raw) => !KILL_OFF_WORDS.has(String(raw ?? '').trim().toLowerCase());

export function costConfig(env = process.env) {
    const prices = {};
    for (const k of BUDGETED) prices[k] = toMicro(Math.max(PRICE_FLOOR_USD[k], usdOf(env[`VIBEBUILD_PRICE_${k.toUpperCase()}_USD`], PRICE_FLOOR_USD[k], 0, 5)));
    return {
        mode: modeOf(env.COST_GUARD_MODE, 'enforce'),
        budgetMode: modeOf(env.VIBEBUILD_BUDGET_MODE, 'report'),
        killSwitch: killSwitchOn(env.VIBEBUILD_KILL_SWITCH),
        ceilingUsd: usdOf(env.VIBEBUILD_DAILY_BUDGET_USD, HARD_CEILING_USD, 0, HARD_CEILING_USD),
        prices,
        alertFraction: 0.8,
        ip: {
            buildHourly: intOf(env.COST_IP_BUILDS_PER_HOUR, 120, 1, 2000),
            buildDaily: intOf(env.COST_IP_BUILDS_PER_DAY, 600, 1, 10000),
            llmHourly: intOf(env.COST_IP_LLM_PER_HOUR, 120, 1, 2000),
            heavyHourly: intOf(env.COST_IP_HEAVY_PER_HOUR, 60, 1, 1000),
            // Callers that proved nothing (no verified token) on routes that allow it: a much smaller share of an address.
            anonLlmHourly: intOf(env.COST_IP_ANON_LLM_PER_HOUR, 20, 1, 500),
        },
        userHourly: Object.fromEntries(Object.entries(USER_HOURLY).map(([k, d]) => [k, intOf(env[`COST_USER_${k.toUpperCase()}_PER_HOUR`], d, 1, 500)])),
    };
}

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Per-UTC-day counters per key (constant memory per key). */
function createDayCounter({ now = () => Date.now(), maxKeys = 10_000 } = {}) {
    const m = new Map();
    return {
        hit(key, max) {
            const day = utcDay(now());
            const cur = m.get(key);
            const n = cur && cur.day === day ? cur.n : 0;
            if (n >= max) return false;
            m.delete(key); m.set(key, { day, n: n + 1 });
            while (m.size > maxKeys) m.delete(m.keys().next().value);
            return true;
        },
    };
}

// ---- Budget stores ---------------------------------------------------------------------------------------------------------------

/** Test double. NEVER used outside the test runner: a production process without the database settings must refuse, not count in memory. */
export class MemorySpendStore {
    days = new Map();
    paused = false;
    failing = false;
    _row(day) { let r = this.days.get(day); if (!r) this.days.set(day, (r = { booked: 0, calls: 0, byKind: {}, marks: [] })); return r; }
    _check() { if (this.failing) throw new Error('store unavailable'); }
    async book(day, micro, capMicro, kind) {
        this._check();
        const r = this._row(day);
        if (this.paused) return { ok: false, reason: 'paused', booked: r.booked };
        if (r.booked + micro > capMicro) return { ok: false, reason: 'global_cap', booked: r.booked };
        r.booked += micro; r.calls += 1; r.byKind[kind] = (r.byKind[kind] || 0) + micro;
        return { ok: true, booked: r.booked };
    }
    async release(day, micro, kind) { this._check(); const r = this._row(day); r.booked = Math.max(0, r.booked - micro); r.byKind[kind] = Math.max(0, (r.byKind[kind] || 0) - micro); }
    async get(day) { this._check(); const r = this._row(day); return { booked: r.booked, calls: r.calls, byKind: { ...r.byKind }, paused: this.paused }; }
    async mark(day, key) { this._check(); const r = this._row(day); if (r.marks.includes(key)) return false; r.marks.push(key); return true; }
}

/** Database store: the SECURITY DEFINER functions of migration 20261128000000 (service role only). Every method throws on any failure. */
export function createSupabaseSpendStore(client) {
    const call = async (fn, args) => {
        const { data, error } = await client.rpc(fn, args);
        if (error) throw new Error(`${fn} failed: ${error.code || error.message || 'error'}`);
        return data;
    };
    const num = (v) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error('malformed answer'); return n; };
    return {
        async book(day, micro, capMicro, kind) {
            const o = await call('vibebuild_spend_book', { p_day: day, p_micro: micro, p_cap_micro: capMicro, p_kind: kind });
            if (o?.ok === true) return { ok: true, booked: num(o.booked) };
            if (o?.ok === false && (o.reason === 'global_cap' || o.reason === 'paused')) return { ok: false, reason: o.reason, booked: num(o.booked) };
            throw new Error('vibebuild_spend_book: malformed answer');
        },
        async release(day, micro, kind) { await call('vibebuild_spend_release', { p_day: day, p_micro: micro, p_kind: kind }); },
        async get(day) {
            const o = await call('vibebuild_spend_get', { p_day: day });
            return { booked: num(o?.booked), calls: num(o?.calls), byKind: o?.by_kind && typeof o.by_kind === 'object' ? o.by_kind : {}, paused: o?.paused === true };
        },
        async mark(day, key) { return (await call('vibebuild_spend_mark', { p_day: day, p_key: key })) === true; },
    };
}

// ---- Counters (no ids, no tokens, no prompts) --------------------------------------------------------------------------------------

export function createCostStats({ now = () => Date.now(), log = console.log, logEveryMs = 60_000 } = {}) {
    let since = now();
    const counts = new Map(); // `${kind}|${decision}` -> n
    const last = new Map();   // decision -> { at, pending }
    return {
        record(kind, decision, mode) {
            const key = `${kind}|${decision}`;
            counts.set(key, (counts.get(key) || 0) + 1);
            if (decision === 'allowed') return;
            const st = last.get(decision) || { at: -Infinity, pending: 0 };
            st.pending += 1;
            if (now() - st.at >= logEveryMs) {
                try { log(`[cost-guard] mode=${mode} decision=${decision} kind=${kind} count_since_last_log=${st.pending}`); } catch { /* logging never breaks a request */ }
                st.at = now(); st.pending = 0;
            }
            last.set(decision, st);
        },
        snapshot() {
            const rows = []; const totals = {};
            for (const [key, n] of counts) { const [kind, decision] = key.split('|'); rows.push({ kind, decision, count: n }); totals[decision] = (totals[decision] || 0) + n; }
            rows.sort((a, b) => b.count - a.count);
            return { since: new Date(since).toISOString(), totals, rows };
        },
        reset() { counts.clear(); last.clear(); since = now(); },
    };
}

// ---- Refusals the app can handle ---------------------------------------------------------------------------------------------------
// Old Android versions print the server's "error" text for a 429 as it is, and "HTTP <code>: <error>" for anything else; they never
// parse "code". So every 429 here is a plain sentence a person can read, and the 503s are plain too. No upgrade or paywall wording.
const REFUSALS = {
    ip_limit: { status: 429, error: 'Too many requests from this network right now. Please try again in a while.', refusal: 'limit' },
    user_hourly: { status: 429, error: 'You are doing that too often. Please try again in a while.', refusal: 'hourly_limit' },
    daily_capacity: { status: 429, error: "We have reached today's build capacity. Please try again tomorrow.", refusal: 'limit' },
    paused: { status: 503, error: 'Building is paused for a short while. Please try again later.', refusal: 'limit', retryAfter: 600 },
    budget_unavailable: { status: 503, error: 'Building is temporarily unavailable. Please try again in a few minutes.', refusal: 'limit', retryAfter: 120 },
};
const refusalBody = (decision) => ({ ok: false, decision, status: REFUSALS[decision].status, retryAfter: REFUSALS[decision].retryAfter, refusal: REFUSALS[decision].refusal, body: { error: REFUSALS[decision].error, code: decision } });

// ---- The guard ---------------------------------------------------------------------------------------------------------------------

export function createCostGuard({
    env = process.env,
    store = null,
    now = () => Date.now(),
    report = reportFailure,
    log = console.log,
    stats = createCostStats({ now, log }),
    resolveStore = null,
} = {}) {
    let hourly = createWindowLimiter({ windowMs: WINDOW_MS, max: 1, maxKeys: 20_000, now });
    let ipDaily = createDayCounter({ now });
    let resolved = store;
    const getStore = () => {
        if (resolved) return resolved;
        resolved = typeof resolveStore === 'function' ? resolveStore() : null;
        if (!resolved) throw new Error('no spend store configured');
        return resolved;
    };
    const cfg = () => costConfig(env);

    const alert = async (day, key, flow, message, ctx) => {
        try { if (await getStore().mark(day, key)) report(flow, new Error(message), ctx); } catch { /* an alert never fails a request */ }
    };

    /**
     * Step 1 (cheap, in memory): kill switch, per-IP window, per-person window.
     * @param {string} kind one of KINDS
     * @param {{req:any, userId?:string|null, verified?:boolean, internal?:boolean}} who userId must be a VERIFIED id (token or signed internal)
     *        unless `verified` is false (report mode: the body id, counted but never trusted). `internal` requests (our own Telegram bot over
     *        loopback) skip the IP window: they all share the loopback address.
     * @returns {{ok:true, release:()=>void}|{ok:false, status:number, body:object, decision:string, refusal:string, retryAfter?:number}}
     */
    function precheck(kind, { req, userId = null, internal = false, verified = true } = {}) {
        const c = cfg();
        const taken = [];
        const release = () => { for (const k of taken.splice(0)) hourly.release(k); };
        if (c.killSwitch) { stats.record(kind, 'paused', 'kill_switch'); return refusalBody('paused'); }
        if (c.mode === 'off') return { ok: true, release };
        const enforce = c.mode === 'enforce';
        const block = (decision) => {
            stats.record(kind, enforce ? decision : `would_${decision}`, c.mode);
            if (enforce) { release(); return refusalBody(decision); }
            return null;
        };
        const group = GROUP[kind];
        if (!internal) {
            const ip = String(req?.ip || 'unknown');
            const ipMax = group === 'build' ? c.ip.buildHourly : group === 'llm' ? (verified ? c.ip.llmHourly : c.ip.anonLlmHourly) : c.ip.heavyHourly;
            const ipKey = `ip:${group}:${verified ? 'v' : 'a'}:${ip}`;
            if (!hourly.hit(ipKey, ipMax)) { const r = block('ip_limit'); if (r) return r; } else taken.push(ipKey);
            if (group === 'build' && !ipDaily.hit(`ipd:${ip}`, c.ip.buildDaily)) { const r = block('ip_limit'); if (r) return r; }
        }
        if (userId && USER_HOURLY[kind]) {
            const uKey = `u:${kind}:${userId}`;
            if (!hourly.hit(uKey, c.userHourly[kind])) { const r = block('user_hourly'); if (r) return r; } else taken.push(uKey);
        }
        return { ok: true, release };
    }

    /**
     * Step 2: book the call's list price against the global daily budget. Fails closed in enforce mode when the store cannot be used.
     * Kinds without a price (apk, save, fork) pass. `release` gives the booking back (use it only when nothing was spent).
     * @returns {Promise<{ok:true, release:()=>Promise<void>}|{ok:false,...}>}
     */
    async function book(kind) {
        const c = cfg();
        const noop = { ok: true, release: async () => {} };
        if (c.killSwitch) { stats.record(kind, 'paused', 'kill_switch'); return refusalBody('paused'); }
        if (c.budgetMode === 'off' || !BUDGETED.includes(kind)) return noop;
        const enforce = c.budgetMode === 'enforce';
        const micro = c.prices[kind];
        const capMicro = toMicro(c.ceilingUsd);
        const day = utcDay(now());
        let r;
        try { r = await getStore().book(day, micro, capMicro, kind); }
        catch (e) {
            log(`[cost-guard] budget store unusable${enforce ? ', refusing' : ', allowing (report mode)'}: ${e?.message || 'error'}`);
            stats.record(kind, enforce ? 'budget_unavailable' : 'would_budget_unavailable', c.budgetMode);
            if (enforce) { try { report('capacity:vibebuild_budget_store', new Error('VibeBuild budget store unusable: builds refused'), { mode: c.budgetMode }); } catch { /* never throws */ } return refusalBody('budget_unavailable'); }
            return noop;
        }
        if (!r.ok) {
            const decision = r.reason === 'paused' ? 'paused' : 'daily_capacity';
            if (decision === 'daily_capacity') await alert(day, 'alert_cap', 'capacity:vibebuild_budget_ceiling', 'VibeBuild reached its daily spend ceiling: costed routes refuse until the next UTC day', { booked_usd: (r.booked / USD_MICRO).toFixed(2), ceiling_usd: String(c.ceilingUsd) });
            stats.record(kind, enforce ? decision : `would_${decision}`, c.budgetMode);
            return enforce ? refusalBody(decision) : noop;
        }
        stats.record(kind, 'allowed', c.budgetMode);
        if (r.booked >= capMicro * c.alertFraction) await alert(day, 'alert_warn', 'capacity:vibebuild_budget_80pct', `VibeBuild spend reached ${Math.round(c.alertFraction * 100)}% of the daily ceiling`, { booked_usd: (r.booked / USD_MICRO).toFixed(2), ceiling_usd: String(c.ceilingUsd) });
        let released = false;
        return { ok: true, release: async () => { if (released) return; released = true; try { await getStore().release(day, micro, kind); } catch { /* the budget stays slightly over-counted: the safe side */ } } };
    }

    async function snapshot() {
        const c = cfg();
        let today = null;
        try { today = await getStore().get(utcDay(now())); } catch { today = null; }
        return {
            mode: c.mode, budgetMode: c.budgetMode, killSwitch: c.killSwitch, ceilingUsd: c.ceilingUsd,
            prices: Object.fromEntries(Object.entries(c.prices).map(([k, v]) => [k, v / USD_MICRO])),
            today: today && { bookedUsd: today.booked / USD_MICRO, calls: today.calls, byKindUsd: Object.fromEntries(Object.entries(today.byKind).map(([k, v]) => [k, Number(v) / USD_MICRO])), paused: today.paused },
            scope: 'IP and per-person windows: this machine since its last restart. Budget: all machines, database.',
            ...stats.snapshot(),
        };
    }

    /** Tests only: forget every window, counter and (when resolved lazily) the store. */
    function reset() {
        hourly = createWindowLimiter({ windowMs: WINDOW_MS, max: 1, maxKeys: 20_000, now });
        ipDaily = createDayCounter({ now });
        if (resolveStore) resolved = null;
        stats.reset();
    }

    return { precheck, book, snapshot, stats, config: cfg, reset };
}

// Production singleton. The store is the database (service role client); outside the test runner there is no memory fallback.
let supabaseClient = null;
const resolveDefaultStore = () => {
    if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return new MemorySpendStore();
    if (!supabaseClient) throw new Error('spend store not wired');
    return createSupabaseSpendStore(supabaseClient);
};
export const costGuard = createCostGuard({ resolveStore: resolveDefaultStore });
export function useSupabaseForSpend(client) { supabaseClient = client; }

/** Sends a refusal from the guard (Retry-After included) and names the cause for lib/buildRefusal.js. */
export function sendRefusal(res, r, { refuse = null } = {}) {
    if (r.retryAfter) res.set('Retry-After', String(r.retryAfter));
    if (refuse) refuse(res, r.refusal, r.decision);
    return res.status(r.status).json(r.body);
}
