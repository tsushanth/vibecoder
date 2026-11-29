// Per-project free quotas for vibe.verify, kept as DATA. Nothing here charges anyone: the owner rule is "meter everything, charge
// nothing" until critical mass. The defaults are the free tier from the services study (50 verifications and 10 finds a month,
// at most 200 finds a day); the operator can change the platform defaults through the environment (see config.js) and a single
// project through the admin API (verify_app_settings.overrides). The platform's tier multiplier (backend/lib/tierLimits.js) does NOT
// touch these on purpose: a paid builder tier must not silently multiply a vendor cost, and these caps are not in LIMIT_DEFS.
export const QUOTA_DEFS = Object.freeze({
    freeVerificationsPerMonth: { default: 50,  min: 0, max: 1_000_000, label: 'email verifications per month' },
    freeFindsPerMonth:         { default: 10,  min: 0, max: 100_000,   label: 'business address finds per month' },
    findsPerDay:               { default: 200, min: 0, max: 100_000,   label: 'finds per day (free tier 200, a paid tier later 5000)' },
    requestsPerDay:            { default: 500, min: 0, max: 10_000_000, label: 'verify requests of every kind per day (request cap)' },
});

export const defaultQuotas = () => Object.fromEntries(Object.entries(QUOTA_DEFS).map(([k, d]) => [k, d.default]));

/** Validates an admin-supplied per-project override object. It replaces the whole set: {} clears every override. */
export function validateQuotaOverrides(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['overrides must be an object'] };
    const errors = []; const overrides = {};
    for (const k of Object.keys(input)) {
        const d = Object.hasOwn(QUOTA_DEFS, k) ? QUOTA_DEFS[k] : null;
        if (!d) { errors.push(`unknown quota ${k.slice(0, 40)}`); continue; }
        const v = input[k];
        if (!Number.isInteger(v) || v < d.min || v > d.max) { errors.push(`${k} must be an integer from ${d.min} to ${d.max}`); continue; }
        overrides[k] = v;
    }
    return errors.length ? { ok: false, errors: errors.slice(0, 10) } : { ok: true, overrides };
}

/** Platform defaults with valid stored overrides on top. Junk in storage is ignored rather than trusted. */
export function resolveQuotas(defaults, overrides) {
    const out = { ...defaults };
    if (overrides && typeof overrides === 'object') {
        for (const k of Object.keys(QUOTA_DEFS)) {
            const d = QUOTA_DEFS[k];
            if (Object.hasOwn(overrides, k) && Number.isInteger(overrides[k]) && overrides[k] >= d.min && overrides[k] <= d.max) out[k] = overrides[k];
        }
    }
    return out;
}

// What the person sees at a cap. Plain sentences, no upgrade or price wording (no charging yet). `code` is the stable machine name.
export const CAP_MESSAGES = Object.freeze({
    verify_monthly_quota: 'This app has used its free email checks for this month. They renew at the start of next month.',
    find_monthly_quota: 'This app has used its free address lookups for this month. They renew at the start of next month.',
    find_daily_cap: 'This app has reached its lookup limit for today. Please try again tomorrow.',
    verify_request_cap: 'This app has reached its limit for checks today. Please try again tomorrow.',
    verify_rate_limited_ip: 'Too many checks from this network right now. Please try again in a while.',
    verify_rate_limited_user: 'You are doing that too often. Please try again in a while.',
});
