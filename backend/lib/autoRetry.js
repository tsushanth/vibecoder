// Automatic retry of a failed build or change (owner, 29 Dec 2026: "why are we showing failures to user ... retry till we get it").
//
// OFF unless AUTO_RETRY_ENABLED is exactly "true". With it off, every route behaves exactly as before.
//
// When on, a build or change the worker reports as failed is sent to the worker again, quietly: the person keeps the "still
// working" state the app already shows, and sees the failure only when every allowed try failed. Limits, all enforced here:
//   - tries:  AUTO_RETRY_MAX_TRIES (default 3, 1..4) worker runs per job, the first one included;
//   - time:   AUTO_RETRY_TIME_CAP_MS (default 17 min) from the first dispatch. A retry starts only when a whole worker run
//             (AUTO_RETRY_ATTEMPT_MS, default 480 s, the worker's own deadline) still fits inside it;
//   - money:  AUTO_RETRY_COST_CAP_USD (default 0.10) per job. Each run counts what the worker reported it cost, or
//             AUTO_RETRY_ATTEMPT_USD (default 0.024, the 95th percentile of a build or change) when it reported nothing;
//   - backoff: 5 s before the second try, 15 s before the third (a provider hiccup passes);
//   - never for a change that reached the app (committed is not false), the day's model budget, or a quota answer;
//     a safety-scan failure gets at most one more try (the scan still judges the new draft).
// Defaults come from 30 days of real failures (2 to 29 Dec 2026, real users): 55 of 61 failed at the worker's 480 s deadline, so
// 17 minutes allows one retry after a full-length failure and two after quick ones.
// The person is never charged for a failed try: a change's allowance is given back as before when the last try fails, an extra
// try books nothing against the person, and a build is counted only when it is ready.
// Every failed try is still recorded (auto_retry event with its error code, and the worker_error report), so dashboards and alerts
// keep seeing failures.

export const AUTO_RETRY_DEFAULTS = Object.freeze({
    maxTries: 3,
    timeCapMs: 17 * 60_000,
    attemptMs: 480_000,
    costCapUsd: 0.10,
    attemptUsd: 0.024,
    backoffMs: Object.freeze([5_000, 15_000]),
});

const num = (v, def, lo, hi) => {
    const n = Number(v);
    if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return def;
    return Math.min(hi, Math.max(lo, n));
};

/** The settings, clamped. Pure: pass the environment. */
export function autoRetryConfig(env = process.env) {
    const d = AUTO_RETRY_DEFAULTS;
    return {
        enabled: env.AUTO_RETRY_ENABLED === 'true',
        maxTries: Math.round(num(env.AUTO_RETRY_MAX_TRIES, d.maxTries, 1, 4)),
        timeCapMs: num(env.AUTO_RETRY_TIME_CAP_MS, d.timeCapMs, 60_000, 25 * 60_000),
        attemptMs: num(env.AUTO_RETRY_ATTEMPT_MS, d.attemptMs, 30_000, 600_000),
        costCapUsd: num(env.AUTO_RETRY_COST_CAP_USD, d.costCapUsd, 0, 0.5),
        attemptUsd: num(env.AUTO_RETRY_ATTEMPT_USD, d.attemptUsd, 0.001, 0.5),
        // "5000,15000": the wait before the 2nd and 3rd try, each 0..60 s
        backoffMs: env.AUTO_RETRY_BACKOFF_MS ? String(env.AUTO_RETRY_BACKOFF_MS).split(',').map((v) => num(v.trim(), 5_000, 0, 60_000)).slice(0, 3) : d.backoffMs,
    };
}

// The worker's failure causes (worker/lib/generate.js) as stored in app events; anything else is 'unknown'.
export const FAIL_CAUSES = Object.freeze(['provider_error', 'timeout', 'check_failed', 'scan_failed', 'no_files', 'declined_text', 'budget', 'edit_failed', 'quota', 'unknown']);

// The worker's own words for the failures that have no cause field yet (a worker older than this change).
const SCAN_WORDS = /could not finish this app safely/i;
const QUOTA_WORDS = /usage limit reached/i;
const TOO_LONG_WORDS = /took too long/i;

/** The failure's cause: the worker's `cause` when it sent one, else read from its message. */
export function failCause({ cause, message } = {}) {
    if (typeof cause === 'string' && FAIL_CAUSES.includes(cause)) return cause;
    const m = String(message || '');
    if (SCAN_WORDS.test(m)) return 'scan_failed';
    if (QUOTA_WORDS.test(m)) return 'quota';
    if (TOO_LONG_WORDS.test(m)) return 'timeout';
    return 'unknown';
}

/**
 * Whether one more try may start, and after how long.
 * job: { startedAt, tries (runs so far), spentUsd, scanRetries }; failure: { cause, message, committed, costUsd, change }.
 * Returns { retry: true, waitMs, cause } or { retry: false, why, cause }.
 */
export function decideRetry(config, job, failure, now = Date.now()) {
    const cause = failCause(failure);
    const no = (why) => ({ retry: false, why, cause });
    if (!config?.enabled) return no('off');
    if (failure?.change && failure.committed !== false) return no('committed'); // the change may have reached the app: never twice
    if (cause === 'budget' || cause === 'quota') return no(cause); // will not come back today
    if (cause === 'scan_failed' && (job.scanRetries || 0) >= 2) return no('scan_again'); // scanRetries counts scan failures (noteFailure runs first)
    if (job.tries >= config.maxTries) return no('tries');
    const waitMs = config.backoffMs[Math.min(job.tries - 1, config.backoffMs.length - 1)] || 0;
    if (now - job.startedAt + waitMs + config.attemptMs > config.timeCapMs) return no('time');
    if ((job.spentUsd || 0) + config.attemptUsd > config.costCapUsd + 1e-9) return no('cost');
    return { retry: true, waitMs, cause };
}

/** What one finished run cost: the worker's figure, or the estimate when it sent none. */
export function runCost(config, reported) {
    const n = Number(reported);
    return Number.isFinite(n) && n >= 0 ? Math.max(n, 0) : config.attemptUsd;
}

/** A new job's ledger. */
export const newJob = (now = Date.now()) => ({ startedAt: now, tries: 1, spentUsd: 0, scanRetries: 0 });

/** Records a failed run on the job (cost and scan count). */
export function noteFailure(config, job, failure) {
    job.spentUsd += runCost(config, failure?.costUsd);
    if (failCause(failure) === 'scan_failed') job.scanRetries = (job.scanRetries || 0) + 1;
    return job;
}

/**
 * The async builds waiting for their worker callback (one API machine): what was sent, so a failed build can be sent again.
 * Bounded (max entries, ttl); lost on a restart, in which case the build fails as it did before.
 */
export function createBuildJobs({ max = 500, ttlMs = 40 * 60_000, now = () => Date.now() } = {}) {
    const m = new Map();
    const sweep = () => {
        const t = now();
        for (const [k, v] of m) if (v.until < t) m.delete(k);
        while (m.size > max) m.delete(m.keys().next().value);
    };
    return {
        remember(projectId, entry) { if (!projectId) return; m.delete(projectId); m.set(projectId, { ...entry, job: entry.job || newJob(now()), until: now() + ttlMs }); sweep(); },
        get(projectId) { sweep(); return m.get(projectId) || null; },
        forget(projectId) { m.delete(projectId); },
        size() { return m.size; },
        clear() { m.clear(); },
    };
}
