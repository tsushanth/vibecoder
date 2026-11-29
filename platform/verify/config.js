// vibe.verify settings, read from the proxy's environment. OFF unless VERIFY_ENABLED is exactly "true".
//
// Environment (all optional; none is read when VERIFY_ENABLED is not "true", and no value is ever logged):
//   VERIFY_ENABLED                      "true" turns the primitive on. Anything else: every verify route answers 503 verify_unavailable.
//   MILLIONVERIFIER_API_KEY             Fly secret. Without it vibe.verify.email answers {verdict:"unknown", reason:"unavailable"}.
//   EXA_API_KEY                         Fly secret. Without it vibe.verify.find answers {verdict:"unknown", reason:"unavailable"}
//                                       (find needs both the search provider and the verifier).
//   VERIFY_BUDGET_MODE                  off | report | enforce. Default report: spend is booked and counted, nothing is refused for money.
//   VERIFY_DAILY_BUDGET_USD             platform-wide ceiling per UTC day in the booked estimate (default 1, i.e. about 30 a month; max 10).
//   VERIFY_KILL_SWITCH                  unset/0/false/off/no = running; any other value = no provider call is made (apps get "unknown").
//                                       VIBEBUILD_KILL_SWITCH (the API's switch) is honoured the same way when VERIFY_KILL_SWITCH is not set.
//   VERIFY_FREE_VERIFICATIONS_PER_MONTH, VERIFY_FREE_FINDS_PER_MONTH, VERIFY_FINDS_PER_DAY, VERIFY_REQUESTS_PER_DAY   per-project quotas (quotas.js)
//   VERIFY_IP_EMAIL_PER_HOUR, VERIFY_IP_FIND_PER_HOUR, VERIFY_USER_EMAIL_PER_HOUR, VERIFY_USER_FIND_PER_HOUR           per-address and per-end-user windows
//   VERIFY_COST_VERIFY_MICROS, VERIFY_COST_SEARCH_MICROS   unit cost estimates in millionths of a dollar (the ledger and the budget use them)
// A bad value never stops the proxy: the default is used and the setting NAME is returned in `warnings` (an optional feature must not
// cause an outage). The provider keys live on a non-enumerable `secrets` property so printing or serialising the config never shows them.
import { defaultQuotas, QUOTA_DEFS } from './quotas.js';

const MODES = ['off', 'report', 'enforce'];
const OFF_WORDS = new Set(['0', 'false', 'no']);
const KILL_OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);

export const COST_DEFAULTS_MICROS = Object.freeze({
    verify: 3_900,   // about 0.39 c per verifier call (10k pack price assumed; services study 2.4)
    search: 7_000,   // about 0.7 c per Exa search (pilot: US$1.15 for 167 calls)
});
export const HARD_CEILING_USD = 10;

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

/** True when the kill switch is on. Unrecognised values count as ON (stopped), like VIBEBUILD_KILL_SWITCH in the API. */
export const killSwitchOn = (raw) => !KILL_OFF_WORDS.has(String(raw ?? '').trim().toLowerCase());

export function loadVerifyConfig(env = process.env) {
    const warnings = [];
    const enabled = env.VERIFY_ENABLED === 'true';
    const quotaEnv = { freeVerificationsPerMonth: 'VERIFY_FREE_VERIFICATIONS_PER_MONTH', freeFindsPerMonth: 'VERIFY_FREE_FINDS_PER_MONTH', findsPerDay: 'VERIFY_FINDS_PER_DAY', requestsPerDay: 'VERIFY_REQUESTS_PER_DAY' };
    const quotas = defaultQuotas();
    for (const [k, name] of Object.entries(quotaEnv)) quotas[k] = intIn(env, name, QUOTA_DEFS[k].default, QUOTA_DEFS[k].min, QUOTA_DEFS[k].max, warnings);
    let ceilingUsd = Number(env.VERIFY_DAILY_BUDGET_USD);
    if (env.VERIFY_DAILY_BUDGET_USD === undefined || String(env.VERIFY_DAILY_BUDGET_USD).trim() === '') ceilingUsd = 1;
    else if (!Number.isFinite(ceilingUsd) || ceilingUsd < 0) { warnings.push('VERIFY_DAILY_BUDGET_USD'); ceilingUsd = 1; }
    ceilingUsd = Math.min(HARD_CEILING_USD, ceilingUsd);   // the environment can only lower the ceiling that lives in code
    const cfg = {
        enabled,
        budgetMode: modeOf(env.VERIFY_BUDGET_MODE, 'report', 'VERIFY_BUDGET_MODE', warnings),
        killSwitchRaw: env.VERIFY_KILL_SWITCH ?? env.VIBEBUILD_KILL_SWITCH ?? '',   // the API's own emergency switch, if the operator also sets it on this app, stops provider spend here too
        dailyBudgetMicros: Math.round(ceilingUsd * 1_000_000),
        quotas,
        limits: {
            ipEmailPerHour: intIn(env, 'VERIFY_IP_EMAIL_PER_HOUR', 20, 1, 100_000, warnings),
            ipFindPerHour: intIn(env, 'VERIFY_IP_FIND_PER_HOUR', 10, 1, 100_000, warnings),
            userEmailPerHour: intIn(env, 'VERIFY_USER_EMAIL_PER_HOUR', 30, 1, 100_000, warnings),
            userFindPerHour: intIn(env, 'VERIFY_USER_FIND_PER_HOUR', 5, 1, 100_000, warnings),
        },
        costsMicros: {
            verify: intIn(env, 'VERIFY_COST_VERIFY_MICROS', COST_DEFAULTS_MICROS.verify, 0, 1_000_000, warnings),
            search: intIn(env, 'VERIFY_COST_SEARCH_MICROS', COST_DEFAULTS_MICROS.search, 0, 1_000_000, warnings),
        },
        warnings,
    };
    Object.defineProperty(cfg, 'secrets', {
        value: { millionVerifierKey: env.MILLIONVERIFIER_API_KEY?.trim() || null, exaKey: env.EXA_API_KEY?.trim() || null },
        enumerable: false,
    });
    return cfg;
}
