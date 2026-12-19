// Daily check for the one billing gap the webhook cannot see by itself: a user RevenueCat says is entitled ("pro"/"team" active)
// whose user_subscriptions row gives no paid access. Candidates are everyone with a RevenueCat event in the last LOOKBACK_DAYS
// (the v1 REST API cannot list subscribers). Each mismatch is logged and reported (failure reporter); nothing is written.
// Off unless REVENUECAT_SECRET_API_KEY is set. Started from server.js once a day (first run a few minutes after boot).

import { rowGrantsAccess } from './entitlementState.js';

export const LOOKBACK_DAYS = 40;
const DAY = 86_400_000;

/**
 * @param {{ listCandidates: (sinceIso: string) => Promise<string[]>, fetchEntitlement: (userId: string) => Promise<{ active: boolean, tier?: string, expiresAtMs?: number|null }>,
 *   readRow: (userId: string) => Promise<object|null>, report: (msg: string, ctx: object) => void, log?: (line: string) => void, now?: () => number }} deps
 */
export function createRcEntitlementAudit({ listCandidates, fetchEntitlement, readRow, report, log = console.log, now = () => Date.now() }) {
    async function runOnce() {
        const t = now();
        const ids = [...new Set((await listCandidates(new Date(t - LOOKBACK_DAYS * DAY).toISOString())).filter((v) => typeof v === 'string' && v))];
        const missing = []; let checked = 0; let errors = 0;
        for (const id of ids) {
            try {
                const ent = await fetchEntitlement(id);
                checked++;
                if (!ent?.active) continue;
                const row = await readRow(id);
                if (!rowGrantsAccess(row, t)) missing.push({ user: id.slice(0, 8), tier: ent.tier || 'pro', rowTier: row?.tier || 'none', rowStatus: row?.status || 'none' });
            } catch { errors++; }
        }
        log(`[billing] RevenueCat entitlement audit: ${ids.length} candidates, ${checked} checked, ${missing.length} entitled without a paid row, ${errors} errors`);
        if (missing.length) {
            console.error(`[billing] ENTITLED BUT NOT PRO: ${missing.map((m) => `${m.user} (${m.tier}; row ${m.rowTier}/${m.rowStatus})`).join(', ')}`);
            report(`RevenueCat entitled but not Pro: ${missing.length} user(s)`, { users: missing.map((m) => m.user).join(',').slice(0, 200), count: String(missing.length) });
        }
        return { candidates: ids.length, checked, missing, errors };
    }
    return { runOnce };
}
