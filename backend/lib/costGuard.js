// Cost guard for every route that spends money: model calls (generate, retry, tweak, plan, suggest-ideas) and build-server work
// (APK export, save, fork). It answers three questions before a request is allowed to spend:
//
//   1. Is spending switched off?            kill switch (env, always on, fails closed on any unrecognised value)
//   2. Is this network / this person at a cap?   per-IP and per-person windows (in memory, per machine)
//   3. Is there money left today?           ONE global daily budget for the whole product, booked in the database
//
// The day's ceiling SCALES WITH ACTIVE CREATORS (owner answer 87, 2026-12-16):
//     ceiling = min( VIBEBUILD_DAILY_BUDGET_USD if set,  min( hard maximum, max( floor $10, $0.50 x creators active in the last 24 h ) ) )
//   the hard maximum is VIBEBUILD_MAX_DAILY_BUDGET_USD (default $150, at most $500 in code); VIBEBUILD_DAILY_BUDGET_USD can only LOWER the result;
//   the creator count is read from app_events (build_started / tweak_started) at most every 10 minutes and cached.
// Booked prices are the measured averages and the environment can only RAISE them; the counters live in the database so the ceiling holds
// across restarts and machines; alerts at 80% and at the ceiling; no in-memory store outside the test runner.
// The BUDGET STORE FAILS CLOSED (D5, owner 2026-12-18, replacing answer 87's fail open): when the spend ledger cannot be read, NEW priced
// AI work (generate, retry, tweak, plan, ideas, ...) is refused with 503 "temporarily unavailable, try again shortly" in enforce mode, a
// line is logged and an alert goes to the owner through the failure reporter (lib/failureReporter.js: deduped and emailed), at most once per
// 10 minutes per machine. Work already running keeps going. Unpriced kinds (apk, save, fork) cost no AI money and are still allowed.
// ROLLBACK to fail open: flyctl secrets set VIBEBUILD_BUDGET_FAIL_OPEN=true -a vibecoder-api (a new secret; report mode also never refuses).
// The CREATOR COUNT still fails open: a missing count uses the last known count, or the hard maximum when there is none.
// MONTHLY LOSS BUDGET (D4, owner 2026-12-18): $500 per UTC month (VIBEBUILD_MONTHLY_BUDGET_USD); checkMonthBudget() alerts once at 50% and
// once at 80% of the month's booked spend. It alerts only; the daily ceiling is what refuses.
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
//   VIBEBUILD_BUDGET_MODE off | report | enforce  default ENFORCE since 2026-12-16 (answer 87). ROLLBACK: set it to `report` (books and counts,
//                         never refuses) with one command: flyctl secrets set VIBEBUILD_BUDGET_MODE=report -a vibecoder-api
//   For both: 0/false/no/off mean off (with a warning); an unrecognised value means enforce (a typo never switches protection off).
//   VIBEBUILD_KILL_SWITCH unset/0/false/off/no = running; ANY other value = every costed route answers 503 (and a warning is logged).
//
// Identity is NOT decided here: lib/generateAuth.js (token / internal signature) and lib/actAs.js do that. This module only counts
// and limits, keyed on the identity those return, never on a userId that came from a request body without proof.
import { createWindowLimiter } from './rateWindow.js';
import { reportFailure } from './failureReporter.js';
import { clientIp, ipLabel } from './clientIp.js';
import { langFromRequest, refusalText, userLangLookup as defaultLangLookup } from './refusalI18n.js';

export const MONTHLY_BUDGET_USD = 500;              // D4: hard loss budget per UTC month (alerts at MONTH_ALERT_LEVELS of it)
export const MONTH_ALERT_LEVELS = Object.freeze([0.5, 0.8]);
export const FLOOR_CEILING_USD = 10;                // the day's ceiling never scales below this (VIBEBUILD_DAILY_BUDGET_USD can still lower it)
/** Kept for callers and tests: the floor is the ceiling with no creators counted. */
export const HARD_CEILING_USD = FLOOR_CEILING_USD;
export const PER_CREATOR_USD = 0.5;                 // added to the ceiling per creator active in the last 24 h (COST_PER_CREATOR_USD can change it, 0 to 5)
export const MAX_CEILING_DEFAULT_USD = 150;         // the hard maximum per UTC day (VIBEBUILD_MAX_DAILY_BUDGET_USD, 10 to MAX_CEILING_LIMIT_USD)
export const MAX_CEILING_LIMIT_USD = 500;           // most the environment may set as the hard maximum
export const USD_MICRO = 1_000_000;
export const toMicro = (usd) => Math.round(usd * USD_MICRO);
/**
 * Prices booked per call, in USD: the MEASURED AVERAGES (answer 87; the 0.03 booked before was about 3 times the real cost). The environment
 * can only raise them.
 * generate / retry / tweak: measured on the build server's outcomes.jsonl, 1 to 15 December 2026 (428 builds, 418 changes; failures, repairs and
 * fallback models included): mean 0.010 and 0.011, 95th percentile 0.021 and 0.024. Booked at 0.011 and 0.012: the mean plus about 10% for
 * timed-out attempts, which outcomes.jsonl records as 0. The day's sum therefore tracks real spend; single expensive builds (worst since
 * October: 0.14, a fallback model) average out over a day.
 * revert: no model call (a git revert on the build server); 0.01 kept as a small booking for the build-server work.
 * plan / ideas: one short model call each, 0.004 (#380).
 * autopilot: one weekly proposal call per app with Autopilot on (lib/autopilot.js), about 4,500 tokens in and 300 out on claude-haiku-4-5: 0.008.
 * If the worker goes back to a Sonnet-class generator (about 0.10 a build), raise VIBEBUILD_PRICE_*_USD first.
 */
export const PRICE_FLOOR_USD = Object.freeze({ generate: 0.011, retry: 0.011, tweak: 0.012, revert: 0.01, plan: 0.004, ideas: 0.004, autopilot: 0.008 });
export const BUDGETED = Object.freeze(Object.keys(PRICE_FLOOR_USD));

const MODES = ['off', 'report', 'enforce'];
const OFF_WORDS = new Set(['0', 'false', 'no']);
const KILL_OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);
const WINDOW_MS = 60 * 60 * 1000;

// Which IP bucket a kind belongs to, and the per-person hourly cap of each kind (before env clamping).
const GROUP = { generate: 'build', retry: 'build', tweak: 'build', plan: 'llm', ideas: 'ideas', apk: 'heavy', revert: 'heavy', save: 'heavy', fork: 'heavy', read: 'read', preview: 'heavy', register: 'register', autopilot: 'ideas' };
const USER_HOURLY = { generate: 30, retry: 30, tweak: 60, plan: 20, apk: 20, revert: 20, save: 60, fork: 30 }; // ideas: IP only
export const KINDS = Object.freeze(Object.keys(GROUP));
// The kill switch stops what SPENDS: model calls and build-server work. Viewing apps (read), sign-up (register) and viewing a preview
// keep working while it is on, so an emergency spend stop never takes the product down.
//   generate  POST /api/projects/generate        plan   POST /api/projects/plan        ideas  POST /api/projects/suggest-ideas
//   retry     POST /api/projects/:id/retry       tweak  POST /api/projects/:id/tweak   fork   POST /api/projects/:id/fork
//   apk       POST /api/projects/:id/export-apk  save   POST /api/projects/save        preview POST /api/deploy/preview (upload)
//   revert    POST /api/projects/:id/revert/:sha
export const KILLABLE = Object.freeze(new Set(['generate', 'retry', 'tweak', 'plan', 'ideas', 'apk', 'revert', 'save', 'fork', 'preview', 'autopilot']));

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

export const killSwitchOn = (raw) => {
    const on = !KILL_OFF_WORDS.has(String(raw ?? '').trim().toLowerCase());
    if (on && !/^(1|on|true|yes)$/i.test(String(raw).trim())) warnOnce(`kill:${raw}`, '[cost-guard] VIBEBUILD_KILL_SWITCH has an unrecognised value and is treated as ON (stopped); use off to run');
    return on;
};

export function costConfig(env = process.env) {
    const prices = {};
    for (const k of BUDGETED) prices[k] = toMicro(Math.max(PRICE_FLOOR_USD[k], usdOf(env[`VIBEBUILD_PRICE_${k.toUpperCase()}_USD`], PRICE_FLOOR_USD[k], 0, 5)));
    const maxUsd = usdOf(env.VIBEBUILD_MAX_DAILY_BUDGET_USD, MAX_CEILING_DEFAULT_USD, FLOOR_CEILING_USD, MAX_CEILING_LIMIT_USD);
    // VIBEBUILD_DAILY_BUDGET_USD: an upper limit that can only LOWER the scaled ceiling (unset = no extra limit).
    const lowerUsd = (env.VIBEBUILD_DAILY_BUDGET_USD === undefined || String(env.VIBEBUILD_DAILY_BUDGET_USD).trim() === '' || !Number.isFinite(Number(env.VIBEBUILD_DAILY_BUDGET_USD)))
        ? null : usdOf(env.VIBEBUILD_DAILY_BUDGET_USD, maxUsd, 0, maxUsd);
    // The ceiling with no creators counted (the floor, or lower): what the per-ADDRESS share is taken from, so one address cannot book more
    // just because many other people are building.
    const ceilingUsd = Math.min(FLOOR_CEILING_USD, lowerUsd ?? FLOOR_CEILING_USD);
    const share = usdOf(env.COST_IP_DAILY_SHARE, 0.15, 0.02, 0.5);
    return {
        mode: modeOf(env.COST_GUARD_MODE, 'report', 'COST_GUARD_MODE'),            // the per-ADDRESS windows
        userMode: modeOf(env.COST_USER_MODE, 'enforce', 'COST_USER_MODE'),         // the per-PERSON windows (generate 30/h and plan 20/h were always enforced)
        budgetMode: modeOf(env.VIBEBUILD_BUDGET_MODE, 'enforce', 'VIBEBUILD_BUDGET_MODE'),
        killSwitch: killSwitchOn(env.VIBEBUILD_KILL_SWITCH),
        ceilingUsd,
        floorUsd: FLOOR_CEILING_USD,
        maxUsd,
        lowerUsd,
        perCreatorUsd: usdOf(env.COST_PER_CREATOR_USD, PER_CREATOR_USD, 0, 5),
        prices,
        alertFraction: 0.8,
        // D4 (owner, 2026-12-18): VibeBuild's hard loss budget per calendar month (UTC). Alerts at 50% and 80% of it, counted from the
        // month's booked spend (the same ledger as the daily ceiling). VIBEBUILD_MONTHLY_BUDGET_USD changes the amount.
        monthlyBudgetUsd: usdOf(env.VIBEBUILD_MONTHLY_BUDGET_USD, MONTHLY_BUDGET_USD, 10, 100_000),
        // D5 (owner, 2026-12-18): when the spend store cannot be read, new costed work is REFUSED (fail closed) in enforce mode.
        // ROLLBACK to the old fail-open behaviour: flyctl secrets set VIBEBUILD_BUDGET_FAIL_OPEN=true -a vibecoder-api
        failOpen: /^(1|on|true|yes)$/i.test(String(env.VIBEBUILD_BUDGET_FAIL_OPEN ?? '').trim()),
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
        // Per-person daily caps (UTC day). tweak: 150 changes a day per account (owner decision 2026-12-18, docs/PRICING.md); about $1.80
        // a day at the mean change cost, so one account cannot run up an unbounded bill. COST_USER_TWEAK_PER_DAY can change it.
        userDaily: { retry: intOf(env.COST_USER_RETRY_PER_DAY, 20, 1, 500), tweak: intOf(env.COST_USER_TWEAK_PER_DAY, 150, 1, 5000) },
    };
}

/**
 * The day's ceiling in USD for `activeCreators` (people who started a build or a change in the last 24 h).
 * `null` (count unknown) = the hard maximum: the guard fails open. VIBEBUILD_DAILY_BUDGET_USD, when set, can only lower the result.
 */
export function dailyCeilingUsd(c, activeCreators) {
    const n = Number.isFinite(activeCreators) && activeCreators >= 0 ? activeCreators : null;
    const scaled = n === null ? c.maxUsd : Math.min(c.maxUsd, Math.max(c.floorUsd, c.perCreatorUsd * n));
    return Math.round(Math.min(scaled, c.lowerUsd ?? Infinity) * USD_MICRO) / USD_MICRO;
}

/**
 * Creators active in the last 24 h (distinct user_id on build_started / tweak_started), read at most every `ttlMs` and cached. `get()` never
 * waits for the database: it returns the cached count (or null before the first answer) and starts a refresh in the background when the
 * cached one is old. `load()` is the query: it resolves to a number or throws.
 */
export function createActiveCreators({ load, ttlMs = 10 * 60_000, now = () => Date.now(), log = console.warn, onFail = null } = {}) {
    let count = null; let at = -Infinity; let inflight = null; let lastError = null;
    const refresh = () => {
        if (inflight || typeof load !== 'function') return inflight;
        inflight = Promise.resolve().then(load).then((n) => {
            const v = Number(n);
            if (!Number.isFinite(v) || v < 0) throw new Error('malformed count');
            count = Math.floor(v); at = now(); lastError = null;
        }).catch((e) => {
            lastError = e?.message || 'error';
            at = now() - ttlMs + 60_000; // try again in a minute, not on every request
            try { log(`[cost-guard] active creator count unavailable (${lastError}); using ${count === null ? 'the hard maximum' : `the last count ${count}`}`); } catch { /* never throws */ }
            try { onFail?.(lastError, count); } catch { /* never throws */ }
        }).finally(() => { inflight = null; });
        return inflight;
    };
    return {
        get() { if (now() - at >= ttlMs) void refresh(); return count; },
        refresh,
        state: () => ({ count, at: Number.isFinite(at) && count !== null ? new Date(at).toISOString() : null, error: lastError }),
    };
}

/** The production count: one paged read of app_events (only user_id), never throws past `load` (the caller catches). */
export function supabaseActiveCreatorsLoader(client, { timeoutMs = 3000, maxRows = 20_000 } = {}) {
    return async () => {
        const since = new Date(Date.now() - 86_400_000).toISOString();
        const users = new Set();
        const deadline = Date.now() + timeoutMs;
        for (let from = 0; from < maxRows; from += 1000) {
            if (Date.now() > deadline) throw new Error('count timed out');
            const q = client.from('app_events').select('user_id').in('event', ['build_started', 'tweak_started']).gte('created_at', since).order('created_at').range(from, from + 999);
            let timer;
            const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('count timed out')), Math.max(1, deadline - Date.now())); timer.unref?.(); });
            let r;
            try { r = await Promise.race([q, limit]); } finally { clearTimeout(timer); }
            if (r?.error?.code === 'PGRST103') break; // past the last row (count is a multiple of 1000): no more rows
            if (r?.error) throw new Error(`count failed: ${r.error.code || r.error.message || 'error'}`);
            const rows = Array.isArray(r?.data) ? r.data : [];
            for (const row of rows) if (row?.user_id) users.add(row.user_id);
            if (rows.length < 1000) break;
        }
        return users.size;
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
    async monthBooked(fromDay, toDay) { this._check(); let t = 0; for (const [d, r] of this.days) if (d >= fromDay && d <= toDay) t += r.booked; return t; }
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
        /** Booked micro-USD from fromDay to toDay inclusive (YYYY-MM-DD, UTC): the month-to-date figure of the monthly budget. */
        async monthBooked(fromDay, toDay) {
            let timer;
            const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('month read timed out')), timeoutMs); timer.unref?.(); });
            try {
                const { data, error } = await Promise.race([Promise.resolve(client.from('vibebuild_spend_daily').select('booked_micro').gte('day', fromDay).lte('day', toDay)), limit]);
                if (error) throw new Error(`month read failed: ${error.code || error.message || 'error'}`);
                return (data || []).reduce((a, r) => a + num(r.booked_micro), 0);
            } finally { clearTimeout(timer); }
        },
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
// The sentence is sent in the person's language when it is known (lib/refusalI18n.js); English below is the fallback.
// `refusal` is the closed reason lib/buildRefusal.js writes on build_refused events; 503s are NOT "limit" (they are our outage or pause).
const REFUSALS = {
    ip_limit: { status: 429, error: 'Too many requests from this network right now. Please try again in a while.', refusal: 'limit' },
    user_hourly: { status: 429, error: 'You are doing that too often. Please try again in a while.', refusal: 'hourly_limit' },
    user_daily: { status: 429, error: "You have reached today's limit. It resets at midnight UTC; please try again then.", refusal: 'daily_limit' },
    daily_capacity: { status: 429, error: 'Building is very busy right now. Please try again later.', refusal: 'limit', retryAfter: 1800 },
    paused: { status: 503, error: 'Building is paused for a short while. Please try again later.', refusal: 'paused', retryAfter: 600 },
    budget_unavailable: { status: 503, error: 'Building is temporarily unavailable. Please try again in a few minutes.', refusal: 'unavailable', retryAfter: 120 },
};
// user_daily: Retry-After is the time to the next UTC midnight, when the day's count resets, and the body says when (resets_at).
const nextUtcMidnight = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };
const refusalBody = (decision, nowMs = Date.now()) => {
    const daily = decision === 'user_daily';
    const reset = daily ? nextUtcMidnight(nowMs) : null;
    return { ok: false, decision, status: REFUSALS[decision].status, retryAfter: daily ? Math.max(1, Math.ceil((reset - nowMs) / 1000)) : REFUSALS[decision].retryAfter,
        refusal: REFUSALS[decision].refusal, body: { error: REFUSALS[decision].error, code: decision, ...(daily && { resets_at: new Date(reset).toISOString() }) } };
};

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
    activeCreators = null,      // createActiveCreators(): the count the ceiling scales with (null = no count, the hard maximum)
    langLookup = null,          // createUserLangLookup(): the person's app language for a refusal (null = request headers only)
    failOpenAlertMs = 10 * 60_000,
} = {}) {
    let hourly = createWindowLimiter({ windowMs: WINDOW_MS, max: 1, maxKeys: 20_000, now });
    let dayCount = createDayCounter({ now });
    let resolved = store;
    let sink = onDecision;
    let lastIpLog = -Infinity;
    const callers = new Map(); // `${kind}|${version}` -> { proved, tokenless, at, lastProved, lastTokenless }
    const getStore = () => {
        if (resolved) return resolved;
        resolved = typeof resolveStore === 'function' ? resolveStore() : null;
        if (!resolved) throw new Error('no spend store configured');
        return resolved;
    };
    const cfg = () => costConfig(env);
    const note = (kind, decision, mode, req) => {
        stats.record(kind, decision, mode);
        if (decision !== 'allowed' && sink) { try { sink({ kind, decision: decision.replace(/^would_/, ''), mode, req }); } catch { /* never breaks a request */ } }
    };

    const alert = async (day, key, flow, message, ctx) => {
        try { if (await getStore().mark(day, key)) report(flow, new Error(message), ctx); } catch { /* an alert never fails a request */ }
    };
    // Alerts that cannot be deduped in the store (because the store is what failed): at most one per `failOpenAlertMs` per machine and flow.
    const lastLocal = new Map();
    const alertLocal = (flow, message, ctx) => {
        const t = lastLocal.get(flow);
        if (t !== undefined && now() - t < failOpenAlertMs) return;
        lastLocal.set(flow, now());
        try { report(flow, new Error(message), ctx); } catch { /* never throws */ }
    };
    const creatorsNow = () => { try { return activeCreators ? activeCreators.get() : null; } catch { return null; } };
    /** The day's ceiling in USD right now (scaled by active creators; the hard maximum when the count is unknown). */
    const ceilingNow = (c = cfg()) => dailyCeilingUsd(c, creatorsNow());
    /** Adds the person's language to a refusal (only when one is sent, so a lookup never slows an allowed request). */
    const localized = async (r, req, userId) => {
        try {
            const lang = langFromRequest(req) || (langLookup && userId ? await langLookup.get(userId) : null);
            if (lang) r.lang = lang;
        } catch { /* English */ }
        return r;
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
        const block = (decision) => {
            note(kind, enforce ? decision : `would_${decision}`, c.mode, req);
            if (enforce) { hold.release(); return refusalBody(decision); }
            return null;
        };
        if (!internal) {
            const ip = clientIp(req, env);
            if (c.mode === 'report') logIpOnce(req, ip);
            const group = GROUP[kind];
            const identity = IDENTITY_KINDS.has(kind);
            const max = identity ? c.ip.lookupHourly : { ideas: c.ip.ideasHourly, heavy: c.ip.heavyHourly, read: c.ip.readHourly, register: c.ip.registerHourly }[group];
            const key = identity ? `ip:lookup:${ip}` : `ip:${group}:${ip}`;
            if (!hourly.hit(key, max)) { const r = block('ip_limit'); if (r) return r; } else hold.add(() => hourly.release(key));
            if (!identity && BUDGETED.includes(kind) && group === 'build') { // (none today: kept so a priced kind without identity is never unmetered)
                const dKey = `ipd:${ip}`; const price = c.prices[kind];
                if (!dayCount.hit(dKey, c.ipDailyMicro, price)) { const r = block('ip_limit'); if (r) return r; } else hold.add(() => dayCount.release(dKey, price));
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
            if (!hourly.hit(key, max)) { note(kind, 'ip_limit', 'enforce', req); hold.release(); return refusalBody('ip_limit'); }
            hold.add(() => hourly.release(key));
        }
        // The strict address windows (COST_GUARD_MODE): for anyone not proved-and-established.
        if (c.mode !== 'off' && !internal && IDENTITY_KINDS.has(kind) && !(proved && established)) {
            const enforceIp = c.mode === 'enforce';
            const blockIp = () => { note(kind, enforceIp ? 'ip_limit' : 'would_ip_limit', c.mode, req); if (enforceIp) { hold.release(); return refusalBody('ip_limit'); } return null; };
            const max = { build: c.ip.buildHourly, llm: c.ip.llmHourly, heavy: c.ip.heavyHourly }[group];
            const key = `ip:${group}:${ip}`;
            if (!hourly.hit(key, max)) { const r = blockIp(); if (r) return r; } else hold.add(() => hourly.release(key));
            if (BUDGETED.includes(kind) && group === 'build') {
                const dKey = `ipd:${ip}`; const price = c.prices[kind];
                if (!dayCount.hit(dKey, c.ipDailyMicro, price)) { const r = blockIp(); if (r) return r; } else hold.add(() => dayCount.release(dKey, price));
            }
        }
        if (c.userMode === 'off') return { ok: true, release: hold.release, hold };
        const enforce = c.userMode === 'enforce';
        const block = (decision) => {
            note(kind, enforce ? decision : `would_${decision}`, c.userMode, req);
            if (enforce) { hold.release(); return refusalBody(decision, now()); }
            return null;
        };
        if (proved && USER_HOURLY[kind]) {
            const uKey = `u:${kind}:${userId}`;
            if (!hourly.hit(uKey, c.userHourly[kind])) { const r = block('user_hourly'); if (r) return r; } else hold.add(() => hourly.release(uKey));
        }
        if (proved && c.userDaily[kind]) {
            const dKey = `ud:${kind}:${userId}`;
            if (!dayCount.hit(dKey, c.userDaily[kind])) { const r = block('user_daily'); if (r) return r; } else hold.add(() => dayCount.release(dKey));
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
     * Kinds without a price (apk, save, fork) book nothing but still obey the operator pause; an unusable store does not stop them.
     * Accounts that are not `established`, and internal bots, can book only up to (1 - reserve) of the ceiling.
     * `release` gives the booking back (use it only when nothing was spent).
     * @returns {Promise<{ok:true, release:()=>Promise<void>}|{ok:false,...}>}
     */
    async function book(kind, { established = false, internal = false, anonymousBot = false, req, userId = null } = {}) {
        const c = cfg();
        const noop = { ok: true, release: async () => {}, attach: async () => {} };
        if (c.killSwitch && KILLABLE.has(kind)) { note(kind, 'paused', 'kill_switch', req); return refusalBody('paused'); }
        if (c.budgetMode === 'off') return noop;
        const enforce = c.budgetMode === 'enforce';
        const priced = BUDGETED.includes(kind);
        const micro = priced ? c.prices[kind] : 0;
        const ceilingUsd = ceilingNow(c);
        const ceilingMicro = toMicro(ceilingUsd);
        const pool = internal ? (anonymousBot ? 'bot_anon' : 'bot') : established ? 'est' : 'new';
        const poolCapMicro = Math.floor(ceilingMicro * (pool === 'bot_anon' ? c.botAnonShare : pool === 'bot' ? c.botShare : pool === 'est' ? 1 - c.newReserve : 1 - c.reserveShare));
        const capMicro = ceilingMicro;
        const day = utcDay(now());
        let r;
        try { r = await getStore().book(day, micro, capMicro, kind, pool, poolCapMicro); }
        catch (e) {
            // FAIL CLOSED (D5, owner 2026-12-18; replaces answer 87): a budget we cannot read refuses NEW priced AI work in enforce mode with
            // "temporarily unavailable", and the owner is alerted. Work already running keeps going (its booking is already made).
            if (enforce && priced && !c.failOpen) {
                log(`[cost-guard] budget store unusable, REFUSING new costed work (fail closed): ${e?.message || 'error'}`);
                alertLocal('capacity:vibebuild_budget_store_closed', 'VibeBuild budget store unusable: new AI work is REFUSED (fail closed) until it recovers', { mode: c.budgetMode, kind });
                note(kind, 'budget_unavailable', c.budgetMode, req);
                return localized(refusalBody('budget_unavailable'), req, userId);
            }
            // Report mode (never refuses), an unpriced kind, or the VIBEBUILD_BUDGET_FAIL_OPEN rollback: allowed, logged, and the owner is alerted.
            log(`[cost-guard] budget store unusable, allowing (fail open, mode=${c.budgetMode}): ${e?.message || 'error'}`);
            stats.record(kind, 'allowed_fail_open', c.budgetMode); // counted, but not a refusal: no rate_limited event
            alertLocal('capacity:vibebuild_budget_store', 'VibeBuild budget store unusable: builds are ALLOWED without a spend ceiling (fail open) until it recovers', { mode: c.budgetMode, kind });
            return noop;
        }
        if (!r.ok) {
            const decision = r.reason === 'paused' ? 'paused' : 'daily_capacity';
            if (decision === 'daily_capacity' && r.reason === 'global_cap') await alert(day, 'alert_cap', 'capacity:vibebuild_budget_ceiling', `VibeBuild reached its daily spend ceiling${enforce ? ': costed routes refuse until the ceiling rises or the next UTC day' : ' (report mode: nothing refused)'}`, { booked_usd: (r.booked / USD_MICRO).toFixed(2), ceiling_usd: String(ceilingUsd), active_creators: String(creatorsNow() ?? 'unknown') });
            note(kind, enforce ? decision : `would_${decision}`, c.budgetMode, req);
            return enforce ? localized(refusalBody(decision), req, userId) : noop;
        }
        stats.record(kind, 'allowed', c.budgetMode);
        if (r.booked >= ceilingMicro * c.alertFraction) await alert(day, 'alert_warn', 'capacity:vibebuild_budget_80pct', `VibeBuild spend reached ${Math.round(c.alertFraction * 100)}% of the daily ceiling`, { booked_usd: (r.booked / USD_MICRO).toFixed(2), ceiling_usd: String(ceilingUsd) });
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

    /**
     * D4: month-to-date booked spend against the monthly budget; one alert per level per month (deduped in the store on the month's first
     * day). Called every 10 minutes by server.js (with the hold sweep), not on the request path. Never throws; returns what it saw.
     */
    async function checkMonthBudget() {
        const c = cfg();
        if (c.budgetMode === 'off') return null;
        const today = utcDay(now()); const first = `${today.slice(0, 8)}01`;
        let booked;
        try { booked = await getStore().monthBooked(first, today); }
        catch (e) { log(`[cost-guard] month budget check skipped: ${e?.message || 'error'}`); return null; }
        const budgetMicro = toMicro(c.monthlyBudgetUsd);
        const fired = [];
        for (const level of MONTH_ALERT_LEVELS) {
            if (booked < budgetMicro * level) continue;
            const pct = Math.round(level * 100);
            await alert(first, `month_${pct}`, `capacity:vibebuild_month_budget_${pct}pct`, `VibeBuild AI spend this month reached ${pct}% of the $${c.monthlyBudgetUsd} monthly loss budget`,
                { month_to_date_usd: (booked / USD_MICRO).toFixed(2), budget_usd: String(c.monthlyBudgetUsd), month: first.slice(0, 7) });
            fired.push(pct);
        }
        return { month: first.slice(0, 7), bookedUsd: booked / USD_MICRO, budgetUsd: c.monthlyBudgetUsd, levels: fired };
    }

    async function snapshot() {
        const c = cfg();
        let today = null;
        try { today = await getStore().get(utcDay(now())); } catch { today = null; }
        const ceilingUsd = ceilingNow(c);
        const r2 = (x) => Math.round(x * 100) / 100;
        return {
            mode: c.mode, budgetMode: c.budgetMode, killSwitch: c.killSwitch, ceilingUsd,
            ceilingRule: { floorUsd: c.floorUsd, perCreatorUsd: c.perCreatorUsd, maxUsd: c.maxUsd, lowerUsd: c.lowerUsd, activeCreators24h: creatorsNow(), count: activeCreators ? activeCreators.state() : null, failOpen: c.failOpen || c.budgetMode !== 'enforce' }, monthlyBudgetUsd: c.monthlyBudgetUsd,
            prices: Object.fromEntries(Object.entries(c.prices).map(([k, v]) => [k, v / USD_MICRO])),
            ipDailyUsd: c.ipDailyMicro / USD_MICRO, poolCapsUsd: { established: r2(ceilingUsd * (1 - c.newReserve)), new: r2(ceilingUsd * (1 - c.reserveShare)), bot: r2(ceilingUsd * c.botShare), botAnonymous: r2(ceilingUsd * c.botAnonShare) },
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

    return { precheck, precheckIp, precheckUser, book, sweepHolds, checkMonthBudget, _store: () => getStore(), snapshot, stats, config: cfg, ceiling: () => ceilingNow(), localize: localized, reset, note, setDecisionSink: (fn) => { sink = fn; } };
}

// Production singleton. The store is the database (service role client); outside the test runner there is no memory fallback.
let supabaseClient = null;
const inTests = () => process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
const resolveDefaultStore = () => {
    if (inTests()) return new MemorySpendStore();
    if (!supabaseClient) throw new Error('spend store not wired');
    return createSupabaseSpendStore(supabaseClient, { timeoutMs: intOf(process.env.COST_BUDGET_RPC_TIMEOUT_MS, 2500, 200, 10000) });
};
let lastCountAlert = -Infinity;
const defaultActiveCreators = createActiveCreators({
    load: () => { if (inTests()) return 0; if (!supabaseClient) throw new Error('not wired'); return supabaseActiveCreatorsLoader(supabaseClient)(); },
    onFail: (why) => {
        if (Date.now() - lastCountAlert < 60 * 60_000) return; // at most one an hour per machine
        lastCountAlert = Date.now();
        try { reportFailure('capacity:vibebuild_active_creators', new Error('VibeBuild cost guard cannot count active creators: the ceiling uses the last count or the hard maximum (fail open)'), { error: String(why).slice(0, 60) }); } catch { /* never throws */ }
    },
});
export const costGuard = createCostGuard({ resolveStore: resolveDefaultStore, activeCreators: defaultActiveCreators, langLookup: defaultLangLookup });
export function useSupabaseForSpend(client) { supabaseClient = client; defaultLangLookup.setClient(client); void defaultActiveCreators.refresh(); }
/** Tests only. */
export function _setWarnLog(fn) { warnLog = fn; warned.clear(); }

/** Sends a refusal from the guard (Retry-After included) and names the cause for lib/buildRefusal.js. */
export function sendRefusal(res, r, { refuse = null } = {}) {
    if (r.retryAfter) res.set('Retry-After', String(r.retryAfter));
    if (refuse) refuse(res, r.refusal, r.decision);
    const text = refusalText(r.decision, r.lang || langFromRequest(res.req));
    return res.status(r.status).json(text ? { ...r.body, error: text } : r.body);
}
