// AI budgets above the per-app cap (limits.js): one per maker, summed across all their apps, and alerts on the platform-wide backstop.
//
// The maker of an app is the VibeBuild account that made it (the backend tells the proxy through POST /admin/apps/:app/owner, with the
// account's tier). An app with no known maker has only its own cap and the platform backstop. Each maker has a daily budget for their
// tier; when the sum of their apps' AI spend reaches it, every one of their apps is refused until 00:00 UTC, and no other maker's app is
// affected. Crossing `warnAt` of the budget calls onWarn once per maker per UTC day (the backend tells the maker).
//
// Counters live in the limiter store (Postgres in production), keyed by the UTC day, so they reset at 00:00 UTC on their own.

export const MAKER_TIERS = Object.freeze(['free', 'pro', 'team']);
const DAY_TTL = 26 * 3600;

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const untilNextUtcDay = (ms) => Math.max(1, Math.ceil((Date.parse(utcDay(ms) + 'T00:00:00Z') + 86_400_000 - ms) / 1000));
/** When the day's AI counters start again: the next 00:00 UTC, as an ISO string. */
export const nextUtcMidnight = (ms) => new Date(Date.parse(utcDay(ms) + 'T00:00:00Z') + 86_400_000).toISOString();

/**
 * owners.get(appId) -> { owner, tier } | null. budgets: { free, pro, team } in millionths of a dollar.
 * check() fails closed when the counter cannot be read (like limits.js); an owner lookup that fails counts as "no maker known".
 */
export function createMakerBudget({ store, owners, budgets, warnAt = 0.8, enabled = true, onWarn = async () => {}, log = () => {}, now = () => Date.now() }) {
    const budgetFor = (tier) => (Number.isInteger(budgets?.[tier]) ? budgets[tier] : budgets.free);
    const ownerOf = async (appId) => {
        try {
            const o = await owners.get(appId);
            return o && typeof o.owner === 'string' && o.owner ? o : null;
        } catch { return null; }
    };
    const spendKey = (owner, day) => `makerspend:${owner}:${day}`;

    return {
        enabled,
        async check({ appId }) {
            if (!enabled) return { ok: true };
            const o = await ownerOf(appId);
            if (!o) return { ok: true };
            const t = now();
            try {
                if ((await store.get(spendKey(o.owner, utcDay(t)))) >= budgetFor(o.tier)) return { ok: false, reason: 'maker_ai_cap', retryAfterSec: untilNextUtcDay(t) };
                return { ok: true };
            } catch {
                return { ok: false, reason: 'limiter_unavailable', retryAfterSec: 30 };
            }
        },
        /** Adds spend to the app's maker; returns the maker's total for the day, or null when no maker is known (or off). Never throws. */
        async record({ appId, micros }) {
            if (!enabled) return null;
            const o = await ownerOf(appId);
            if (!o) return null;
            const t = now(); const day = utcDay(t); const budget = budgetFor(o.tier);
            try {
                const total = await store.add(spendKey(o.owner, day), micros, DAY_TTL);
                if (budget > 0 && total >= budget * warnAt && (await store.incr(`makerwarn:${o.owner}:${day}`, DAY_TTL)) === 1) {
                    log(JSON.stringify({ ts: new Date(t).toISOString(), event: 'maker_ai_budget', level: Math.round(warnAt * 100), appId, spentMicros: total, budgetMicros: budget, tier: o.tier }));
                    try { await onWarn({ owner: o.owner, day, spentMicros: total, budgetMicros: budget, tier: o.tier }); } catch { /* a warning never fails a request */ }
                }
                return total;
            } catch { return null; }
        },
    };
}

/**
 * Platform-wide backstop alerts: after each AI spend, `total` is the platform's spend for the day. Each threshold (a fraction of the cap)
 * is logged and reported once per UTC day across all machines (the dedupe counter is in the shared store). Never throws.
 */
export function createPlatformAiAlerts({ store, cap, thresholds = [0.5, 0.8], report = () => {}, log = () => {}, now = () => Date.now() }) {
    return async function afterSpend(total) {
        if (!Number.isFinite(total) || !(cap > 0)) return;
        const t = now(); const day = utcDay(t);
        for (const f of thresholds) {
            if (total < cap * f) continue;
            const pct = Math.round(f * 100);
            try {
                if ((await store.incr(`platformaiwarn:${pct}:${day}`, DAY_TTL)) !== 1) continue;
                const ctx = { spent_usd: (total / 1e6).toFixed(2), cap_usd: (cap / 1e6).toFixed(2), day };
                log(JSON.stringify({ ts: new Date(t).toISOString(), event: 'platform_ai_budget', level: pct, spentMicros: total, capMicros: cap }));
                report(`capacity:platform_ai_${pct}pct`, `vibe.ai platform spend passed ${pct}% of the daily backstop`, ctx);
            } catch { /* an alert never fails a request */ }
        }
    };
}
