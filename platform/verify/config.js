// vibe.verify settings, read from the proxy's environment. OFF unless VERIFY_ENABLED is exactly "true".
//
// Environment (all optional; none is read when VERIFY_ENABLED is not "true", and no value is ever logged):
//   VERIFY_ENABLED                      "true" turns the primitive on. Anything else: the routes do not exist (404 like any unknown path).
//   VERIFY_EMAIL_API_KEY                Fly secret for the email verification provider. Without it email answers {verdict:"unknown", reason:"unavailable"}.
//   VERIFY_SEARCH_API_KEY               Fly secret for the search provider. Without it find answers {verdict:"unknown", reason:"unavailable"}.
//   VERIFY_EMAIL_API_BASE, VERIFY_SEARCH_API_BASE   optional https base URLs replacing the providers' default hosts (a sandbox, or a fake host in tests)
//   VERIFY_BUDGET_MODE                  off | report | enforce. Default ENFORCE: a call that would pass the daily ceiling is not made.
//                                       report books and counts only (for a dry run); off books nothing.
//   VERIFY_DAILY_BUDGET_USD             platform-wide ceiling per UTC day of booked estimates (default 0.5; at most 10).
//   VERIFY_KILL_SWITCH                  unset/0/false/off/no = running; any other value = no provider call is made (apps get "unknown").
//                                       VIBEBUILD_KILL_SWITCH is honoured the same way when VERIFY_KILL_SWITCH is not set. Read at start:
//                                       changing it means restarting the machines.
//   VERIFY_FREE_VERIFICATIONS_PER_MONTH, VERIFY_FREE_FINDS_PER_MONTH, VERIFY_FINDS_PER_DAY, VERIFY_REQUESTS_PER_DAY   per-project quotas (quotas.js)
//   VERIFY_IP_EMAIL_PER_HOUR, VERIFY_IP_FIND_PER_HOUR, VERIFY_IP_GLOBAL_PER_HOUR, VERIFY_USER_EMAIL_PER_HOUR, VERIFY_USER_FIND_PER_HOUR   windows
//   VERIFY_MAX_CONCURRENT_FINDS         finds running at once in this process (default 4); beyond that a find answers "unknown/busy"
//   VERIFY_FIND_DEADLINE_MS             whole-find deadline (default 25000); VERIFY_FETCH_TIMEOUT_MS per request (default 10000)
//   VERIFY_REFUNDS_PER_DAY              unit give-backs per project per day after provider failures (default 20)
//   VERIFY_COST_VERIFY_MICROS, VERIFY_COST_SEARCH_MICROS   unit cost estimates in millionths of a dollar (ledger and budget)
//   VERIFY_BOT_INFO_URL                 the page the crawler's User-Agent points to (default https://vibebuild.cc/verify-bot)
// A bad value never stops the proxy: the default is used and the setting NAME is returned in `warnings` (an optional feature must not
// cause an outage). The provider keys live on a non-enumerable `secrets` property so printing or serialising the config never shows them.
import { defaultQuotas, QUOTA_DEFS } from './quotas.js';

const MODES = ['off', 'report', 'enforce'];
const OFF_WORDS = new Set(['0', 'false', 'no']);
const KILL_OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);

// Estimates in millionths of a dollar per provider call, used by the ledger and the budget. Set them from the providers' price lists.
export const COST_DEFAULTS_MICROS = Object.freeze({ verify: 3_900, search: 7_000 });
export const HARD_CEILING_USD = 10;
export const DEFAULT_CEILING_USD = 0.5;

function intIn(env, name, def, min, max, warnings) {
    const raw = env[name];
    if (raw === undefined || raw === null || String(raw).trim() === '') return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) { warnings.push(name); return def; }
    return n;
}

export function modeOf(raw, dflt, name, warnings = []) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) return dflt;
    if (MODES.includes(v)) return v;
    if (OFF_WORDS.has(v)) { warnings.push(name); return 'off'; }
    warnings.push(name);
    return 'enforce'; // a typo must never switch protection off
}

/** True when the kill switch is on. Unrecognised values count as ON (stopped). */
export const killSwitchOn = (raw) => !KILL_OFF_WORDS.has(String(raw ?? '').trim().toLowerCase());

export function loadVerifyConfig(env = process.env) {
    const warnings = [];
    const enabled = env.VERIFY_ENABLED === 'true';
    const quotaEnv = { freeVerificationsPerMonth: 'VERIFY_FREE_VERIFICATIONS_PER_MONTH', freeFindsPerMonth: 'VERIFY_FREE_FINDS_PER_MONTH', findsPerDay: 'VERIFY_FINDS_PER_DAY', requestsPerDay: 'VERIFY_REQUESTS_PER_DAY' };
    const quotas = defaultQuotas();
    for (const [k, name] of Object.entries(quotaEnv)) quotas[k] = intIn(env, name, QUOTA_DEFS[k].default, QUOTA_DEFS[k].min, QUOTA_DEFS[k].max, warnings);
    let ceilingUsd = Number(env.VERIFY_DAILY_BUDGET_USD);
    if (env.VERIFY_DAILY_BUDGET_USD === undefined || String(env.VERIFY_DAILY_BUDGET_USD).trim() === '') ceilingUsd = DEFAULT_CEILING_USD;
    else if (!Number.isFinite(ceilingUsd) || ceilingUsd < 0) { warnings.push('VERIFY_DAILY_BUDGET_USD'); ceilingUsd = DEFAULT_CEILING_USD; }
    ceilingUsd = Math.min(HARD_CEILING_USD, ceilingUsd);   // the environment can only lower the ceiling that lives in code
    let botInfoUrl = (env.VERIFY_BOT_INFO_URL ?? '').trim() || 'https://vibebuild.cc/verify-bot';
    try { if (new URL(botInfoUrl).protocol !== 'https:') throw new Error('x'); } catch { warnings.push('VERIFY_BOT_INFO_URL'); botInfoUrl = 'https://vibebuild.cc/verify-bot'; }
    const providerUrls = {};
    for (const [k, name] of [['email', 'VERIFY_EMAIL_API_BASE'], ['search', 'VERIFY_SEARCH_API_BASE']]) {
        const raw = (env[name] ?? '').trim();
        if (!raw) continue;
        try { if (new URL(raw).protocol !== 'https:') throw new Error('x'); providerUrls[k] = raw; } catch { warnings.push(name); }
    }
    const cfg = {
        enabled,
        budgetMode: modeOf(env.VERIFY_BUDGET_MODE, 'enforce', 'VERIFY_BUDGET_MODE', warnings),
        killSwitchRaw: env.VERIFY_KILL_SWITCH ?? env.VIBEBUILD_KILL_SWITCH ?? '',
        dailyBudgetMicros: Math.round(ceilingUsd * 1_000_000),
        quotas,
        limits: {
            ipEmailPerHour: intIn(env, 'VERIFY_IP_EMAIL_PER_HOUR', 20, 1, 100_000, warnings),
            ipFindPerHour: intIn(env, 'VERIFY_IP_FIND_PER_HOUR', 10, 1, 100_000, warnings),
            ipGlobalPerHour: intIn(env, 'VERIFY_IP_GLOBAL_PER_HOUR', 60, 1, 100_000, warnings),   // one address (IPv6: one /64) across ALL apps
            userEmailPerHour: intIn(env, 'VERIFY_USER_EMAIL_PER_HOUR', 30, 1, 100_000, warnings),
            userFindPerHour: intIn(env, 'VERIFY_USER_FIND_PER_HOUR', 5, 1, 100_000, warnings),
            refundsPerDay: intIn(env, 'VERIFY_REFUNDS_PER_DAY', 20, 0, 10_000, warnings),
        },
        findDeadlineMs: intIn(env, 'VERIFY_FIND_DEADLINE_MS', 25_000, 1000, 120_000, warnings),
        fetchTimeoutMs: intIn(env, 'VERIFY_FETCH_TIMEOUT_MS', 10_000, 500, 60_000, warnings),
        maxConcurrentFinds: intIn(env, 'VERIFY_MAX_CONCURRENT_FINDS', 4, 1, 100, warnings),
        botInfoUrl,
        providerUrls,
        costsMicros: {
            verify: intIn(env, 'VERIFY_COST_VERIFY_MICROS', COST_DEFAULTS_MICROS.verify, 0, 1_000_000, warnings),
            search: intIn(env, 'VERIFY_COST_SEARCH_MICROS', COST_DEFAULTS_MICROS.search, 0, 1_000_000, warnings),
        },
        warnings,
    };
    Object.defineProperty(cfg, 'secrets', {
        value: { emailKey: env.VERIFY_EMAIL_API_KEY?.trim() || null, searchKey: env.VERIFY_SEARCH_API_KEY?.trim() || null },
        enumerable: false,
    });
    return cfg;
}
