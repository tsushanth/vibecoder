// Keeps each published app's usage limits in step with its creator's subscription tier. Best effort: a proxy or database problem is
// logged by error code only and never fails a deploy, a receipt check or a webhook.
import { overridesForTier, sameOverrides } from '../lib/tierLimits.js';
import { syncVerifyUnlockForUser } from './verifyUnlock.js';
import { unknownApps } from '../lib/proxyUnknownApps.js';

const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;

/** 'applied' | 'unchanged' | 'skipped' | 'failed' */
export async function applyTierLimits(proxyAdmin, subdomain, tier, log = console.warn) {
    if (!proxyAdmin?.configured || typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) return 'skipped';
    try {
        const cur = await proxyAdmin.getLimits(subdomain);
        const want = overridesForTier(tier, cur?.defaults);
        if (sameOverrides(cur?.overrides, want)) return 'unchanged';
        await proxyAdmin.setLimits(subdomain, want);
        return 'applied';
    } catch (e) {
        if (e?.code === 'unknown_app') return 'skipped';
        log(`[tier] limits sync failed app=${subdomain} code=${e?.code || 'error'}`);
        return 'failed';
    }
}

/** Applies the user's current effective tier to every app they have published. */
export async function syncTierLimitsForUser({ supabase, proxyAdmin, userId, getStatus, log = console.warn, unknown = unknownApps }) {
    if (!proxyAdmin?.configured || typeof userId !== 'string' || !userId) return { applied: 0 };
    try {
        const { tier } = await getStatus(userId);
        const { data, error } = await supabase.from('deployments').select('subdomain').eq('user_id', userId).eq('status', 'active');
        if (error) throw error;
        let applied = 0;
        // Apps the proxy does not know (published sites that never used vibe.api/db/auth) answer 404 unknown_app to getLimits, which
        // reports 'skipped'. Their owner write would 404 too, so it is not sent: registration (appRegistry.syncOwner) sets the owner
        // when the app is first registered. The 404 is also remembered (lib/proxyUnknownApps.js) so the next sweeps skip the app
        // without asking; registering it forgets that at once. Together this removes nearly all of the sweep's 404s on the proxy
        // (about 63K a day on 2026-12-23, from 325 sites published before the proxy existed).
        const skip = new Set();
        for (const d of data || []) {
            if (unknown?.has(d.subdomain)) { skip.add(d.subdomain); continue; }
            const r = await applyTierLimits(proxyAdmin, d.subdomain, tier, log);
            if (r === 'applied') applied++;
            else if (r === 'skipped') { skip.add(d.subdomain); unknown?.add(d.subdomain); }
        }
        // the per-maker AI budget follows the account's tier: one write moves every app of the account (and adds a missing owner row)
        for (const d of data || []) {
            if (typeof proxyAdmin.setOwner !== 'function' || typeof d.subdomain !== 'string' || !SUBDOMAIN.test(d.subdomain) || skip.has(d.subdomain)) continue;
            try { await proxyAdmin.setOwner(d.subdomain, userId, typeof tier === 'string' && ['free', 'pro', 'team'].includes(tier) ? tier : 'free'); }
            catch (e) { if (e?.code !== 'not_found' && e?.code !== 'unknown_app') log(`[tier] owner sync failed app=${d.subdomain} code=${e?.code || 'error'}`); }
        }
        return { applied };
    } catch (e) {
        log(`[tier] user sync failed code=${e?.code || 'error'}`);
        return { applied: 0 };
    }
}

/**
 * Re-applies tiers for everyone who has (or had) a paid subscription row, which also catches expiries and downgrades because the
 * effective tier is recomputed. trigger() asks for an early run (debounced) after a subscription event.
 */
export function startTierSweep({ supabase, proxyAdmin, getStatus, unknown = unknownApps, intervalMs = 15 * 60_000, firstRunMs = 120_000, minGapMs = 60_000, log = console.warn, now = () => Date.now() }) {
    let last = 0; let running = null; let timer = null; let first = null;
    async function runOnce() {
        if (running) return running;
        running = (async () => {
            last = now();
            try {
                const { data, error } = await supabase.from('user_subscriptions').select('user_id').in('tier', ['pro', 'team']);
                if (error) throw error;
                // Everyone with a published app is included too: while VIBEBUILD_ALL_FREE is on every user resolves to Pro (5x caps),
                // and when it is turned off the same pass puts those apps back to their real tier. Syncing is idempotent (no write when
                // the limits already match), so the extra users cost one read per app.
                const ids = new Set((data || []).map((r) => r.user_id));
                const dep = await supabase.from('deployments').select('user_id').eq('status', 'active');
                if (dep.error) log(`[tier] sweep deployments read failed code=${dep.error.code || 'error'}`);
                else for (const r of dep.data || []) if (r.user_id) ids.add(r.user_id);
                for (const userId of ids) {
                    await syncTierLimitsForUser({ supabase, proxyAdmin, userId, getStatus, log, unknown });
                    await syncVerifyUnlockForUser({ supabase, proxyAdmin, userId, log });   // no-op unless VIBE_VERIFY_ENABLED is "true"
                }
            } catch (e) { log(`[tier] sweep failed code=${e?.code || 'error'}`); }
        })().finally(() => { running = null; });
        return running;
    }
    if (intervalMs > 0) { timer = setInterval(runOnce, intervalMs); timer.unref?.(); first = setTimeout(runOnce, firstRunMs); first.unref?.(); }
    return {
        runOnce,
        trigger() { if (now() - last >= minGapMs) return runOnce(); return null; },
        stop() { clearInterval(timer); clearTimeout(first); },
    };
}
