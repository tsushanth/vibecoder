// Cost guard for every route that spends money: model calls (generate, retry, tweak, plan, suggest-ideas) and build-server work
// (APK export, save, fork). It answers three questions before a request is allowed to spend:
//
//   1. Is spending switched off?            kill switch (env, always on, fails closed on any unrecognised value)
//   2. Is this network / this person at a cap?   per-IP and per-person windows (in memory, per machine)
//   3. Is there money left today?           ONE global daily budget for the whole product, booked in the database
//
// The budget follows the Audexa radio budget pattern: a ceiling that lives in code (HARD_CEILING_USD) and that the environment can
// only LOWER; booked prices that the environment can only RAISE above a floor; the counters in the database so the ceiling holds
// across restarts and machines; fails CLOSED when the store cannot be read or written (in enforce mode); alerts at 80% and at the
// ceiling; and no in-memory store outside the test runner.
//
// One person or one address must not be able to burn the whole day for everybody, so the ceiling is partitioned:
//   - per address: a share of the ceiling per UTC day (COST_IP_DAILY_SHARE, default 15%) counted in booked dollars;
//   - the day's ceiling is split into POOL CAPS, not reservations: established accounts may book up to 80% of it, new accounts (created less
//     than COST_ESTABLISHED_DAYS ago, or anonymous sign-ins) up to 65%, anonymous Telegram chats up to 20% and linked Telegram users up to 15%.
//     The pool caps add up to more than 100% on purpose; the total ceiling is enforced on top of them. What a pool cap guarantees is that no
//     single group can book more than its cap, so the others are always left at least (ceiling - that cap); it does not set aside money
//     for a group that has not shown up yet.
//
// Modes (read on every request):
//   COST_GUARD_MODE       off | report | enforce  the per-ADDRESS windows. Default REPORT: counts what it would refuse, refuses nothing.
//                         Turn on only after the address in the counters is proven to be the caller's (see the rollout notes).
//   COST_USER_MODE        off | report | enforce  the per-PERSON windows. Default ENFORCE: the hourly caps on generate and plan existed before
//                         and stay on; the person is identified by the proven id, not by the address.
//   VIBEBUILD_BUDGET_MODE off | report | enforce  default report (books and counts, never refuses) until the migration is applied and checked.
//   For both: 0/false/no/off mean off (with a warning); an unrecognised value means enforce (a typo never switches protection off).
//   VIBEBUILD_BUDGET_FAILURE_MODE closed | open   what ENFORCE budget mode does when the budget store cannot be read. Default closed: refuse
//                         (503 budget_unavailable). open: allow the call, book nothing, log and alert once per window. Anything else = closed.
//   VIBEBUILD_KILL_SWITCH unset/0/false/off/no = running; ANY other value = every costed route answers 503 (and a warning is logged).
//
// Identity is NOT decided here: lib/generateAuth.js (token / internal signature) and lib/actAs.js do that. This module only counts
// and limits, keyed on the identity those return, never on a userId that came from a request body without proof.
import { createWindowLimiter } from './rateWindow.js';
import { reportFailure } from './failureReporter.js';
import { clientIp, ipLabel } from './clientIp.js';
import { usageMeterEnabled } from './usageMeterFlag.js';

export const HARD_CEILING_USD = 10;                 // most the product books per UTC day; VIBEBUILD_DAILY_BUDGET_USD can only lower it
export const USD_MICRO = 1_000_000;
export const toMicro = (usd) => Math.round(usd * USD_MICRO);
/** List prices booked per call, in USD: the worst case (the direct generator costs about 0.01 a build; a Sonnet-class model about 0.10). The environment can only raise them. */
export const PRICE_FLOOR_USD = Object.freeze({ generate: 0.10, retry: 0.10, tweak: 0.05, revert: 0.01, plan: 0.004, ideas: 0.004 });
export const BUDGETED = Object.freeze(Object.keys(PRICE_FLOOR_USD));

const MODES = ['off', 'report', 'enforce'];
const OFF_WORDS = new Set(['0', 'false', 'no']);
const KILL_OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);
const WINDOW_MS = 60 * 60 * 1000;

// Which IP bucket a kind belongs to, and the per-person hourly cap of each kind (before env clamping).
const GROUP = { generate: 'build', retry: 'build', tweak: 'build', plan: 'llm', ideas: 'ideas', apk: 'heavy', revert: 'heavy', save: 'heavy', fork: 'heavy', read: 'read', preview: 'heavy', register: 'register' };
const USER_HOURLY = { generate: 30, retry: 30, tweak: 60, plan: 20, apk: 20, revert: 20, save: 60, fork: 30 }; // ideas: IP only
export const KINDS = Object.freeze(Object.keys(GROUP));
// The kill switch stops what SPENDS: model calls and build-server work. Viewing apps (read), sign-up (register) and viewing a preview
// keep working while it is on, so an emergency spend stop never takes the product down.
//   generate  POST /api/projects/generate        plan   POST /api/projects/plan        ideas  POST /api/projects/suggest-ideas
//   retry     POST /api/projects/:id/retry       tweak  POST /api/projects/:id/tweak   fork   POST /api/projects/:id/fork
//   apk       POST /api/projects/:id/export-apk  save   POST /api/projects/save        preview POST /api/deploy/preview (upload)
//   revert    POST /api/projects/:id/revert/:sha
export const KILLABLE = Object.freeze(new Set(['generate', 'retry', 'tweak', 'plan', 'ideas', 'apk', 'revert', 'save', 'fork', 'preview']));

const warned = new Set();
let warnLog = (m) => console.warn(m);
const warnOnce = (key, msg) => { if (!warned.has(key)) { warned.add(key); try { warnLog(msg); } catch { /* never throws */ } } };

function modeOf(raw, dflt, name) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) return dflt;
    if (MODES.includes(v)) return v;
    if (OFF_WORDS.has(v)) { warnOnce(`${name}:${v}`, `[cost-guard] ${name}=${v} is read as off`); return 'off'; }
    warnOnce(`${name}:${v}`, `[cost-guard] unrecognised ${name} value, using enforce (use off, report or enforce)`);
    return 'enforce'; // a typo must never switch protection off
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

/** What enforce budget mode does when the store cannot be read: 'closed' (refuse, the default) or 'open' (allow, book nothing). Anything unrecognised stays closed. */
function failureModeOf(raw) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v || v === 'closed') return 'closed';
    if (v === 'open') return 'open';
    warnOnce(`VIBEBUILD_BUDGET_FAILURE_MODE:${v}`, '[cost-guard] unrecognised VIBEBUILD_BUDGET_FAILURE_MODE value, using closed (use closed or open)');
    return 'closed';
}

export const killSwitchOn = (raw) => {
    const on = !KILL_OFF_WORDS.has(String(raw ?? '').trim().toLowerCase());
    if (on && !/^(1|on|true|yes)$/i.test(String(raw).trim())) warnOnce(`kill:${raw}`, '[cost-guard] VIBEBUILD_KILL_SWITCH has an unrecognised value and is treated as ON (stopped); use off to run');
    return on;
};

export function costConfig(env = process.env) {
    const prices = {};
    for (const k of BUDGETED) prices[k] = toMicro(Math.max(PRICE_FLOOR_USD[k], usdOf(env[`VIBEBUILD_PRICE_${k.toUpperCase()}_USD`], PRICE_FLOOR_USD[k], 0, 5)));
    const ceilingUsd = usdOf(env.VIBEBUILD_DAILY_BUDGET_USD, HARD_CEILING_USD, 0, HARD_CEILING_USD);
    const share = usdOf(env.COST_IP_DAILY_SHARE, 0.15, 0.02, 0.5);
    return {
        mode: modeOf(env.COST_GUARD_MODE, 'report', 'COST_GUARD_MODE'),            // the per-ADDRESS windows
        userMode: modeOf(env.COST_USER_MODE, 'enforce', 'COST_USER_MODE'),         // the per-PERSON windows (generate 30/h and plan 20/h were always enforced)
        budgetMode: modeOf(env.VIBEBUILD_BUDGET_MODE, 'report', 'VIBEBUILD_BUDGET_MODE'),
        budgetFailure: failureModeOf(env.VIBEBUILD_BUDGET_FAILURE_MODE),           // enforce only: closed = refuse when the store is unreadable, open = allow and book nothing
        budgetFailureAlertMs: intOf(env.COST_BUDGET_FAILURE_ALERT_MINUTES, 30, 1, 1440) * 60_000, // open mode: one alert and one log line per this window per machine
        killSwitch: killSwitchOn(env.VIBEBUILD_KILL_SWITCH),
        ceilingUsd,
        prices,
        alertFraction: 0.8,
        // Pool CAPS inside the day's ceiling (not reservations; the ceiling still caps the total, and the caps add up to more than 100%):
        //   established accounts book up to (1 - newReserve) of it, new accounts up to (1 - reserveShare), anonymous Telegram chats up to
        //   botAnonShare and linked Telegram users up to botShare. A pool that is full cannot take from the others' own caps.
        // A booking whose build produced nothing is given back by the sweep after this many minutes (the cleanup cutoff for stuck builds is 20).
        holdMinutes: intOf(env.COST_HOLD_MINUTES, 15, 5, 60),
        reserveShare: usdOf(env.COST_ESTABLISHED_RESERVE, 0.35, 0, 0.8),
        newReserve: usdOf(env.COST_NEW_RESERVE, 0.20, 0, 0.5),
        botShare: usdOf(env.COST_BOT_SHARE, 0.15, 0, 0.5),            // linked Telegram users (builds as their own account, proved by the bot's signature)
        botAnonShare: usdOf(env.COST_BOT_ANON_SHARE, 0.20, 0, 0.5),   // anonymous Telegram chats: a pool of their own, so they cannot use up the linked users'
        establishedDays: intOf(env.COST_ESTABLISHED_DAYS, 3, 1, 90),
        // a share of the ceiling per address per day, but never less than one build (a tiny ceiling must not make building impossible)
        ipDailyMicro: Math.max(prices.generate, Math.floor(toMicro(ceilingUsd) * share)),
        ip: {
            buildHourly: intOf(env.COST_IP_BUILDS_PER_HOUR, 12, 1, 2000),
            llmHourly: intOf(env.COST_IP_LLM_PER_HOUR, 120, 1, 2000),
            ideasHourly: intOf(env.COST_IP_IDEAS_PER_HOUR, 30, 1, 2000),
            heavyHourly: intOf(env.COST_IP_HEAVY_PER_HOUR, 60, 1, 1000),
            readHourly: intOf(env.COST_IP_READ_PER_HOUR, 600, 1, 20000),
            registerHourly: intOf(env.COST_IP_REGISTER_PER_HOUR, 20, 1, 1000),
            // Callers that proved nothing (no verified token) on routes that allow it: a much smaller share of an address.
            anonLlmHourly: intOf(env.COST_IP_ANON_LLM_PER_HOUR, 20, 1, 500),
            // sign-in lookups one address may cause per hour, for everyone on it (bounds the cost of junk tokens; not a per-person limit)
            lookupHourly: intOf(env.COST_IP_LOOKUP_PER_HOUR, 300, 10, 5000),
        },
        userHourly: Object.fromEntries(Object.entries(USER_HOURLY).map(([k, d]) => [k, intOf(env[`COST_USER_${k.toUpperCase()}_PER_HOUR`], d, 1, 500)])),
        // The baseline for callers who proved nothing (per ADDRESS, every mode). Same defaults as the per-person caps; tune on their own.
        unprovedHourly: Object.fromEntries(Object.entries(USER_HOURLY).map(([k, d]) => [k, intOf(env[`COST_UNPROVED_${k.toUpperCase()}_PER_HOUR`], intOf(env[`COST_USER_${k.toUpperCase()}_PER_HOUR`], d, 1, 500), 1, 500)])),
        userDaily: { retry: intOf(env.COST_USER_RETRY_PER_DAY, 20, 1, 500) },
    };
}

/** "Established": an account that is not a throwaway made a minute ago. Anonymous sign-ins never are. */
export function isEstablished(user, env = process.env, nowMs = Date.now()) {
    if (!user || typeof user !== 'object') return false;
    if (user.is_anonymous === true || user.app_metadata?.provider === 'anonymous') return false;
    const created = Date.parse(user.created_at);
    if (!Number.isFinite(created)) return false;
    return nowMs - created >= costConfig(env).establishedDays * 86_400_000;
}

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Per-UTC-day counters per key (constant memory per key). `amount` lets one counter count dollars. */
function createDayCounter({ now = () => Date.now(), maxKeys = 10_000 } = {}) {
    const m = new Map();
    return {
        hit(key, max, amount = 1) {
            const day = utcDay(now());
            const cur = m.get(key);
            const n = cur && cur.day === day ? cur.n : 0;
            if (n + amount > max) return false;
            m.delete(key); m.set(key, { day, n: n + amount });
            while (m.size > maxKeys) m.delete(m.keys().next().value);
            return true;
        },
        release(key, amount = 1) { const cur = m.get(key); if (cur) cur.n = Math.max(0, cur.n - amount); },
    };
}

// ---- Budget stores ---------------------------------------------------------------------------------------------------------------

/** Test double. NEVER used outside the test runner: a production process without the database settings must refuse, not count in memory. */
export class MemorySpendStore {
    days = new Map();
    holds = new Map();      // projectId -> { day, micro, kind, pool, at }
    projects = new Map();   // projectId -> { status, error_reason } (what the sweep reads)
    paused = false;
    failing = false;
    _row(day) { let r = this.days.get(day); if (!r) this.days.set(day, (r = { booked: 0, calls: 0, byKind: {}, byPool: {}, marks: [] })); return r; }
    _check() { if (this.failing) throw new Error('store unavailable'); }
    async book(day, micro, capMicro, kind, pool = null, poolCapMicro = null) {
        this._check();
        const r = this._row(day);
        if (this.paused) return { ok: false, reason: 'paused', booked: r.booked };
        if (r.booked + micro > capMicro) return { ok: false, reason: 'global_cap', booked: r.booked };
        if (pool && poolCapMicro !== null && (r.byPool[pool] || 0) + micro > poolCapMicro) return { ok: false, reason: 'pool_cap', booked: r.booked };
        r.booked += micro; r.calls += 1; r.byKind[kind] = (r.byKind[kind] || 0) + micro;
        if (pool) r.byPool[pool] = (r.byPool[pool] || 0) + micro;
        return { ok: true, booked: r.booked };
    }
    async release(day, micro, kind, pool = null) { this._check(); const r = this._row(day); r.booked = Math.max(0, r.booked - micro); r.byKind[kind] = Math.max(0, (r.byKind[kind] || 0) - micro); if (pool) r.byPool[pool] = Math.max(0, (r.byPool[pool] || 0) - micro); }
    async get(day) { this._check(); const r = this._row(day); return { booked: r.booked, calls: r.calls, byKind: { ...r.byKind }, byPool: { ...r.byPool }, paused: this.paused }; }
    async mark(day, key) { this._check(); const r = this._row(day); if (r.marks.includes(key)) return false; r.marks.push(key); return true; }
    async hold(projectId, h, nowMs = Date.now()) { this._check(); if (!this.holds.has(projectId)) this.holds.set(projectId, { ...h, at: nowMs }); }
    async releaseHold(projectId) { this._check(); const h = this.holds.get(projectId); if (!h) return false; this.holds.delete(projectId); await this.release(h.day, h.micro, h.kind, h.pool); return true; }
    async sweep(minutes, nowMs = Date.now()) {
        this._check();
        let released = 0; let settled = 0;
        for (const [id, h] of [...this.holds]) {
            if (nowMs - h.at < minutes * 60_000) continue;
            this.holds.delete(id);
            const p = this.projects.get(id);
            if (!p || p.status === 'building' || (p.status === 'failed' && /^(DISPATCH_ERROR|TIMEOUT_STUCK|RETRY_EXHAUSTED)/.test(p.error_reason || ''))) { await this.release(h.day, h.micro, h.kind, h.pool); released += 1; } else settled += 1;
        }
        return { released, settled };
    }
}

/**
 * Database store: the SECURITY DEFINER functions of migration 20261128000200 (service role only). Every method throws on any failure,
 * including a call that takes longer than `timeoutMs` (a slow database must not hold every costed request): the guard turns a throw into
 * "refuse" in enforce mode and "allow, and say so" in report mode (booking), and a release that fails is only logged (the budget stays over-counted).
 */
export function createSupabaseSpendStore(client, { timeoutMs = 2500, log = console.warn } = {}) {
    // Bookings that the database committed AFTER the client gave up waiting: released again when the answer finally arrives (counted).
    const late = { released: 0, leaked: 0 };
    const call = async (fn, args, { onLate } = {}) => {
        let timer; let timedOut = false;
        const raw = Promise.resolve(client.rpc(fn, args));
        const limit = new Promise((_, reject) => { timer = setTimeout(() => { timedOut = true; reject(new Error(`${fn} timed out`)); }, timeoutMs); timer.unref?.(); });
        if (onLate) raw.then((r) => { if (timedOut) onLate(r); }, () => {});
        try {
            const { data, error } = await Promise.race([raw, limit]);
            if (error) throw new Error(`${fn} failed: ${error.code || error.message || 'error'}`);
            return data;
        } finally { clearTimeout(timer); }
    };
    const num = (v) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error('malformed answer'); return n; };
    const store = {
        late,
        async book(day, micro, capMicro, kind, pool = null, poolCapMicro = null) {
            const args = { p_day: day, p_micro: micro, p_cap_micro: capMicro, p_kind: kind, p_pool: pool, p_pool_cap_micro: poolCapMicro };
            const onLate = (r) => {
                if (r?.error || r?.data?.ok !== true || !micro) return;
                // The booking committed after the caller was told "failed": nobody holds it, so give it back (and count it either way).
                store.release(day, micro, kind, pool).then(() => { late.released += 1; }, () => { late.leaked += 1; try { log(`[cost-guard] a late booking could not be released (leaked ${micro} micro-USD, ${late.leaked} so far)`); } catch { /* never throws */ } });
            };
            const o = await call('vibebuild_spend_book', args, { onLate });
            if (o?.ok === true) return { ok: true, booked: num(o.booked) };
            if (o?.ok === false && (o.reason === 'global_cap' || o.reason === 'pool_cap' || o.reason === 'paused')) return { ok: false, reason: o.reason, booked: num(o.booked) };
            throw new Error('vibebuild_spend_book: malformed answer');
        },
        async release(day, micro, kind, pool = null) { await call('vibebuild_spend_release', { p_day: day, p_micro: micro, p_kind: kind, p_pool: pool }); },
        async get(day) {
            const o = await call('vibebuild_spend_get', { p_day: day });
            return { booked: num(o?.booked), calls: num(o?.calls), byKind: o?.by_kind && typeof o.by_kind === 'object' ? o.by_kind : {}, byPool: o?.by_pool && typeof o.by_pool === 'object' ? o.by_pool : {}, paused: o?.paused === true, late: { ...late } };
        },
        async mark(day, key) { return (await call('vibebuild_spend_mark', { p_day: day, p_key: key })) === true; },
        async hold(projectId, h) { await call('vibebuild_spend_hold', { p_project: projectId, p_day: h.day, p_micro: h.micro, p_kind: h.kind, p_pool: h.pool ?? null }); },
        async releaseHold(projectId) { return (await call('vibebuild_spend_release_hold', { p_project: projectId })) === true; },
        async sweep(minutes) { const o = await call('vibebuild_spend_sweep', { p_minutes: minutes }); return { released: num(o?.released), settled: num(o?.settled) }; },
    };
    return store;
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
// `refusal` is the closed reason lib/buildRefusal.js writes on build_refused events; 503s are NOT "limit" (they are our outage or pause).
const REFUSALS = {
    ip_limit: { status: 429, error: 'Too many requests from this network right now. Please try again in a while.', refusal: 'limit' },
    user_hourly: { status: 429, error: 'You are doing that too often. Please try again in a while.', refusal: 'hourly_limit' },
    user_daily: { status: 429, error: 'You have reached the limit for today. Please try again tomorrow.', refusal: 'daily_limit' },
    daily_capacity: { status: 429, error: "We have reached today's build capacity. Please try again tomorrow.", refusal: 'limit' },
    paused: { status: 503, error: 'Building is paused for a short while. Please try again later.', refusal: 'paused', retryAfter: 600 },
    budget_unavailable: { status: 503, error: 'Building is temporarily unavailable. Please try again in a few minutes.', refusal: 'unavailable', retryAfter: 120 },
};
// `resetsAtMs` (only passed when VIBEBUILD_USAGE_METER is on, and only for limits that lift on a clock) adds `resetsAt` (ISO) to the body.
const refusalBody = (decision, resetsAtMs = null) => ({ ok: false, decision, status: REFUSALS[decision].status, retryAfter: REFUSALS[decision].retryAfter, refusal: REFUSALS[decision].refusal, body: { error: REFUSALS[decision].error, code: decision, ...(Number.isFinite(resetsAtMs) && { resetsAt: new Date(resetsAtMs).toISOString() }) } });
const nextUtcMidnightMs = (ms) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate() + 1);

// ---- The guard ---------------------------------------------------------------------------------------------------------------------

export function createCostGuard({
    env = process.env,
    store = null,
    now = () => Date.now(),
    report = reportFailure,
    log = console.log,
    stats = createCostStats({ now, log }),
    resolveStore = null,
    onDecision = null,
} = {}) {
    let hourly = createWindowLimiter({ windowMs: WINDOW_MS, max: 1, maxKeys: 20_000, now });
    let dayCount = createDayCounter({ now });
    let resolved = store;
    let sink = onDecision;
    let lastIpLog = -Infinity;
    let lastOpenAlert = -Infinity;
    const callers = new Map(); // `${kind}|${version}` -> { proved, tokenless, at, lastProved, lastTokenless }
    const getStore = () => {
        if (resolved) return resolved;
        resolved = typeof resolveStore === 'function' ? resolveStore() : null;
        if (!resolved) throw new Error('no spend store configured');
        return resolved;
    };
    const cfg = () => costConfig(env);
    // When the meter flag is on, a 429 also says when it lifts: the next UTC midnight for a daily limit, the time the oldest call in the hour
    // leaves the window for an hourly one. Off: null, and the body is what it always was.
    const midnightHint = () => (usageMeterEnabled(env) ? nextUtcMidnightMs(now()) : null);
    const hourlyHint = (key, max) => (usageMeterEnabled(env) ? now() + hourly.retryAfterMs(key, max) : null);
    const note = (kind, decision, mode, req) => {
        stats.record(kind, decision, mode);
        if (decision !== 'allowed' && sink) { try { sink({ kind, decision: decision.replace(/^would_/, ''), mode, req }); } catch { /* never breaks a request */ } }
    };

    const alert = async (day, key, flow, message, ctx) => {
        try { if (await getStore().mark(day, key)) report(flow, new Error(message), ctx); } catch { /* an alert never fails a request */ }
    };

    // report mode only: so the first production deploy can prove which address the guard sees (fly-client-ip vs express req.ip).
    function logIpOnce(req, ip) {
        if (now() - lastIpLog < 60_000) return;
        lastIpLog = now();
        try {
            const fly = req?.headers?.['fly-client-ip'];
            const hops = String(req?.headers?.['x-forwarded-for'] || '').split(',').filter(Boolean).length;
            log(`[cost-guard] ip-check chosen=${ipLabel(ip)} fly_client_ip=${fly ? ipLabel(String(fly)) : 'none'} req_ip=${ipLabel(String(req?.ip ?? ''))} xff_hops=${hops} fly_app=${env.FLY_APP_NAME ? 'yes' : 'no'}`);
        } catch { /* logging only */ }
    }

    // How many calls on each identity route arrive proved and how many arrive with nothing (tokenless), per app version: the number to read in
    // report mode BEFORE the tokenless baseline matters. A log line per route+version at most once a minute, and the totals in the snapshot.
    function tally(kind, req, proved) {
        try {
            const raw = String(req?.headers?.['x-app-version'] ?? '').trim();
            const version = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(raw) ? raw : raw ? 'invalid' : 'none';
            const key = `${kind}|${version}`;
            let e = callers.get(key);
            if (!e) { if (callers.size >= 200) return; e = { proved: 0, tokenless: 0, at: -Infinity, sp: 0, st: 0 }; callers.set(key, e); }
            if (proved) e.proved += 1; else e.tokenless += 1;
            if (now() - e.at >= 60_000) {
                e.at = now();
                log(`[cost-guard] callers kind=${kind} app_version=${version} proved=${e.proved - e.sp} tokenless=${e.tokenless - e.st} (since last line; totals ${e.proved}/${e.tokenless})`);
                e.sp = e.proved; e.st = e.tokenless;
            }
        } catch { /* counting never fails a request */ }
    }

    /** Takes slots and remembers how to give them back. */
    function holder() {
        const taken = []; // [fn]
        return { add: (fn) => taken.push(fn), release: () => { for (const fn of taken.splice(0)) { try { fn(); } catch { /* ignore */ } } } };
    }

    // Routes that identify a person (a sign-in lookup happens after phase 1). The others (read, register, ideas, preview) have no identity.
    const IDENTITY_KINDS = new Set(['generate', 'retry', 'tweak', 'plan', 'apk', 'revert', 'save', 'fork']);

    /**
     * Phase 1 (cheap, in memory, BEFORE any token lookup): the kill switch and the address windows.
     *  - Routes WITHOUT an identity (read, register, ideas, preview): the strict per-address window, as configured.
     *  - Routes WITH an identity: only a generous per-address LOOKUP window here (it bounds how many sign-in lookups one address can cause);
     *    the strict per-address window is applied in phase 2 to callers who are not proved, so people behind one shared network are not
     *    limited as one.
     * `internal` requests (our own signed bot over loopback) skip the address windows: they all share the loopback address.
     */
    function precheckIp(kind, { req, internal = false, hold = holder() } = {}) {
        const c = cfg();
        if (c.killSwitch && KILLABLE.has(kind)) { note(kind, 'paused', 'kill_switch', req); return refusalBody('paused'); }
        if (c.mode === 'off') return { ok: true, release: hold.release, hold };
        const enforce = c.mode === 'enforce';
        const block = (decision, resetMs = null) => {
            note(kind, enforce ? decision : `would_${decision}`, c.mode, req);
            if (enforce) { hold.release(); return refusalBody(decision, resetMs); }
            return null;
        };
        if (!internal) {
            const ip = clientIp(req, env);
            if (c.mode === 'report') logIpOnce(req, ip);
            const group = GROUP[kind];
            const identity = IDENTITY_KINDS.has(kind);
            const max = identity ? c.ip.lookupHourly : { ideas: c.ip.ideasHourly, heavy: c.ip.heavyHourly, read: c.ip.readHourly, register: c.ip.registerHourly }[group];
            const key = identity ? `ip:lookup:${ip}` : `ip:${group}:${ip}`;
            if (!hourly.hit(key, max)) { const r = block('ip_limit', hourlyHint(key, max)); if (r) return r; } else hold.add(() => hourly.release(key));
            if (!identity && BUDGETED.includes(kind) && group === 'build') { // (none today: kept so a priced kind without identity is never unmetered)
                const dKey = `ipd:${ip}`; const price = c.prices[kind];
                if (!dayCount.hit(dKey, c.ipDailyMicro, price)) { const r = block('ip_limit', midnightHint()); if (r) return r; } else hold.add(() => dayCount.release(dKey, price));
            }
        }
        return { ok: true, release: hold.release, hold };
    }

    /**
     * Phase 2: after the sign-in lookup. `userId` is the PROVED id (a verified token's user or a valid internal signature) or null;
     * never a body value. `established` says the proved account is not a fresh one.
     *  - Proved person: per-person hourly (and, for retry, daily) windows. The ADDRESS windows do not apply to an established person
     *    (people on one shared network are separate people); a proved account that is NOT established still counts against the address.
     *  - Not proved: a baseline per-address allowance (enforced in every mode, like the limit the plan route always had) plus the
     *    strict per-address window and the address's daily spend share.
     */
    function precheckUser(kind, { req, userId = null, internal = false, verified = true, established = false, hold = holder() } = {}) {
        const c = cfg();
        if (c.killSwitch && KILLABLE.has(kind)) { note(kind, 'paused', 'kill_switch', req); return refusalBody('paused'); }
        const proved = Boolean(userId) && verified !== false;
        if (IDENTITY_KINDS.has(kind) && !internal) tally(kind, req, proved);
        const ip = clientIp(req, env);
        const group = GROUP[kind];
        // BASELINE for callers who proved nothing, ENFORCED IN EVERY MODE (it is not governed by COST_GUARD_MODE): a small hourly allowance
        // per ADDRESS, never keyed on a client-supplied id (a made-up or someone else's id must not be a window to burn or to escape).
        if (!proved && !internal && IDENTITY_KINDS.has(kind)) {
            const key = `ua:${kind}:${ip}`;
            const max = group === 'llm' ? c.ip.anonLlmHourly : c.unprovedHourly[kind];
            if (!hourly.hit(key, max)) { note(kind, 'ip_limit', 'enforce', req); hold.release(); return refusalBody('ip_limit', hourlyHint(key, max)); }
            hold.add(() => hourly.release(key));
        }
        // The strict address windows (COST_GUARD_MODE): for anyone not proved-and-established.
        if (c.mode !== 'off' && !internal && IDENTITY_KINDS.has(kind) && !(proved && established)) {
            const enforceIp = c.mode === 'enforce';
            const blockIp = (resetMs = null) => { note(kind, enforceIp ? 'ip_limit' : 'would_ip_limit', c.mode, req); if (enforceIp) { hold.release(); return refusalBody('ip_limit', resetMs); } return null; };
            const max = { build: c.ip.buildHourly, llm: c.ip.llmHourly, heavy: c.ip.heavyHourly }[group];
            const key = `ip:${group}:${ip}`;
            if (!hourly.hit(key, max)) { const r = blockIp(hourlyHint(key, max)); if (r) return r; } else hold.add(() => hourly.release(key));
            if (BUDGETED.includes(kind) && group === 'build') {
                const dKey = `ipd:${ip}`; const price = c.prices[kind];
                if (!dayCount.hit(dKey, c.ipDailyMicro, price)) { const r = blockIp(midnightHint()); if (r) return r; } else hold.add(() => dayCount.release(dKey, price));
            }
        }
        if (c.userMode === 'off') return { ok: true, release: hold.release, hold };
        const enforce = c.userMode === 'enforce';
        const block = (decision, resetMs = null) => {
            note(kind, enforce ? decision : `would_${decision}`, c.userMode, req);
            if (enforce) { hold.release(); return refusalBody(decision, resetMs); }
            return null;
        };
        if (proved && USER_HOURLY[kind]) {
            const uKey = `u:${kind}:${userId}`;
            if (!hourly.hit(uKey, c.userHourly[kind])) { const r = block('user_hourly', hourlyHint(uKey, c.userHourly[kind])); if (r) return r; } else hold.add(() => hourly.release(uKey));
        }
        if (proved && c.userDaily[kind]) {
            const dKey = `ud:${kind}:${userId}`;
            if (!dayCount.hit(dKey, c.userDaily[kind])) { const r = block('user_daily', midnightHint()); if (r) return r; } else hold.add(() => dayCount.release(dKey));
        }
        return { ok: true, release: hold.release, hold };
    }

    /** Both phases at once, for routes where the identity is already known. */
    function precheck(kind, opts = {}) {
        const hold = holder();
        const a = precheckIp(kind, { ...opts, hold });
        if (!a.ok) return a;
        return precheckUser(kind, { ...opts, hold });
    }

    /**
     * Step 2: book the call's list price against the global daily budget. Fails closed in enforce mode when the store cannot be used.
     * Kinds without a price (apk, save, fork) book nothing but still obey the operator pause and an unusable store.
     * Accounts that are not `established`, and internal bots, can book only up to (1 - reserve) of the ceiling.
     * `release` gives the booking back (use it only when nothing was spent).
     * @returns {Promise<{ok:true, release:()=>Promise<void>}|{ok:false,...}>}
     */
    async function book(kind, { established = false, internal = false, anonymousBot = false, req } = {}) {
        const c = cfg();
        const noop = { ok: true, release: async () => {}, attach: async () => {} };
        if (c.killSwitch && KILLABLE.has(kind)) { note(kind, 'paused', 'kill_switch', req); return refusalBody('paused'); }
        if (c.budgetMode === 'off') return noop;
        const enforce = c.budgetMode === 'enforce';
        const priced = BUDGETED.includes(kind);
        const micro = priced ? c.prices[kind] : 0;
        const ceilingMicro = toMicro(c.ceilingUsd);
        const pool = internal ? (anonymousBot ? 'bot_anon' : 'bot') : established ? 'est' : 'new';
        const poolCapMicro = Math.floor(ceilingMicro * (pool === 'bot_anon' ? c.botAnonShare : pool === 'bot' ? c.botShare : pool === 'est' ? 1 - c.newReserve : 1 - c.reserveShare));
        const capMicro = ceilingMicro;
        const day = utcDay(now());
        let r;
        try { r = await getStore().book(day, micro, capMicro, kind, pool, poolCapMicro); }
        catch (e) {
            if (enforce && c.budgetFailure === 'open') {
                // Chosen on purpose: an unreadable budget store must not stop the product. The call is allowed and nothing is booked, so the
                // day's total (and the pool caps) undercount while the store is down; the kill switch and the in-memory windows still apply.
                note(kind, 'budget_unavailable_open', c.budgetMode, req);
                if (now() - lastOpenAlert >= c.budgetFailureAlertMs) {
                    lastOpenAlert = now();
                    log(`[cost-guard] budget store unusable, allowing without booking (VIBEBUILD_BUDGET_FAILURE_MODE=open): ${e?.message || 'error'}`);
                    try { report('capacity:vibebuild_budget_store_open', new Error('VibeBuild budget store unusable: calls allowed without booking'), { mode: c.budgetMode, failure_mode: 'open' }); } catch { /* never throws */ }
                }
                return noop;
            }
            log(`[cost-guard] budget store unusable${enforce ? ', refusing' : ', allowing (report mode)'}: ${e?.message || 'error'}`);
            note(kind, enforce ? 'budget_unavailable' : 'would_budget_unavailable', c.budgetMode, req);
            if (enforce) { try { report('capacity:vibebuild_budget_store', new Error('VibeBuild budget store unusable: builds refused'), { mode: c.budgetMode }); } catch { /* never throws */ } return refusalBody('budget_unavailable'); }
            return noop;
        }
        if (!r.ok) {
            const decision = r.reason === 'paused' ? 'paused' : 'daily_capacity';
            if (decision === 'daily_capacity' && r.reason === 'global_cap') await alert(day, 'alert_cap', 'capacity:vibebuild_budget_ceiling', 'VibeBuild reached its daily spend ceiling: costed routes refuse until the next UTC day', { booked_usd: (r.booked / USD_MICRO).toFixed(2), ceiling_usd: String(c.ceilingUsd) });
            note(kind, enforce ? decision : `would_${decision}`, c.budgetMode, req);
            return enforce ? refusalBody(decision, decision === 'daily_capacity' ? midnightHint() : null) : noop;
        }
        stats.record(kind, 'allowed', c.budgetMode);
        if (r.booked >= ceilingMicro * c.alertFraction) await alert(day, 'alert_warn', 'capacity:vibebuild_budget_80pct', `VibeBuild spend reached ${Math.round(c.alertFraction * 100)}% of the daily ceiling`, { booked_usd: (r.booked / USD_MICRO).toFixed(2), ceiling_usd: String(c.ceilingUsd) });
        if (!micro) return noop;
        let released = false; let heldFor = null;
        return {
            ok: true,
            /** Ties this booking to a build, so the sweep can give it back if the build never produces anything. Best effort; never throws. */
            attach: async (projectId) => { try { await getStore().hold(projectId, { day, micro, kind, pool }); heldFor = projectId; } catch { /* without a hold the booking simply stays until the end of the day */ } },
            release: async () => {
                if (released) return; released = true;
                try { if (heldFor) { await getStore().releaseHold(heldFor); } else await getStore().release(day, micro, kind, pool); } catch { /* the budget stays slightly over-counted: the safe side */ }
            },
        };
    }

    /**
     * Gives back the bookings of builds that never produced anything (see the sweep function in the migration). Called by the cleanup route and
     * by an interval in server.js; never throws. Returns { released, settled } or null when nothing ran.
     */
    async function sweepHolds() {
        const c = cfg();
        if (c.budgetMode === 'off') return null;
        try {
            const r = await getStore().sweep(c.holdMinutes);
            if (r.released || r.settled) log(`[cost-guard] hold sweep released=${r.released} settled=${r.settled}`);
            return r;
        } catch (e) { log(`[cost-guard] hold sweep skipped: ${e?.message || 'error'}`); return null; }
    }

    async function snapshot() {
        const c = cfg();
        let today = null;
        try { today = await getStore().get(utcDay(now())); } catch { today = null; }
        return {
            mode: c.mode, budgetMode: c.budgetMode, budgetFailureMode: c.budgetFailure, killSwitch: c.killSwitch, ceilingUsd: c.ceilingUsd,
            prices: Object.fromEntries(Object.entries(c.prices).map(([k, v]) => [k, v / USD_MICRO])),
            ipDailyUsd: c.ipDailyMicro / USD_MICRO, poolCapsUsd: { established: c.ceilingUsd * (1 - c.newReserve), new: c.ceilingUsd * (1 - c.reserveShare), bot: c.ceilingUsd * c.botShare, botAnonymous: c.ceilingUsd * c.botAnonShare },
            today: today && { bookedUsd: today.booked / USD_MICRO, calls: today.calls, byKindUsd: Object.fromEntries(Object.entries(today.byKind).map(([k, v]) => [k, Number(v) / USD_MICRO])), byPoolUsd: Object.fromEntries(Object.entries(today.byPool || {}).map(([k, v]) => [k, Number(v) / USD_MICRO])), paused: today.paused, lateBookings: today.late },
            callers: [...callers.entries()].map(([k, e]) => { const [kind, version] = k.split('|'); return { kind, version, proved: e.proved, tokenless: e.tokenless }; }),
            scope: 'IP and per-person windows: this machine since its last restart. Budget: all machines, database.',
            ...stats.snapshot(),
        };
    }

    /** Tests only: forget every window, counter and (when resolved lazily) the store. */
    function reset() {
        hourly = createWindowLimiter({ windowMs: WINDOW_MS, max: 1, maxKeys: 20_000, now });
        dayCount = createDayCounter({ now });
        if (resolveStore) resolved = null;
        lastIpLog = -Infinity;
        callers.clear();
        stats.reset();
    }

    return { precheck, precheckIp, precheckUser, book, sweepHolds, _store: () => getStore(), snapshot, stats, config: cfg, reset, note, setDecisionSink: (fn) => { sink = fn; } };
}

// Production singleton. The store is the database (service role client); outside the test runner there is no memory fallback.
let supabaseClient = null;
const resolveDefaultStore = () => {
    if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return new MemorySpendStore();
    if (!supabaseClient) throw new Error('spend store not wired');
    return createSupabaseSpendStore(supabaseClient, { timeoutMs: intOf(process.env.COST_BUDGET_RPC_TIMEOUT_MS, 2500, 200, 10000) });
};
export const costGuard = createCostGuard({ resolveStore: resolveDefaultStore });
export function useSupabaseForSpend(client) { supabaseClient = client; }
/** Tests only. */
export function _setWarnLog(fn) { warnLog = fn; warned.clear(); }

/** Sends a refusal from the guard (Retry-After included) and names the cause for lib/buildRefusal.js. */
export function sendRefusal(res, r, { refuse = null } = {}) {
    if (r.retryAfter) res.set('Retry-After', String(r.retryAfter));
    if (refuse) refuse(res, r.refusal, r.decision);
    return res.status(r.status).json(r.body);
}
