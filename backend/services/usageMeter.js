// The numbers behind the visible usage meter (GET /api/usage): builds used and left today, tweaks left on one project, and when the daily
// count resets. It READS the counters the limits themselves use (services/fairUse.js: subscription_usage rows, UTC day for builds, per
// project for tweaks) and the same configured limits (lib/allFree.js fairUseConfig), and has no query of its own, so what the meter says is
// what the next request will be checked against. A failed lookup is reported as unknown (null), never as zero used.
import { countTodayUsage, countProjectTweaks, nextUtcMidnight } from './fairUse.js';
import { fairUseConfig } from '../lib/allFree.js';

const left = (limit, used) => (used === null ? null : Math.max(0, limit - used));

/**
 * @returns {Promise<{builds:{used:number|null,limit:number,left:number|null,resetsAt:string}, tweaks?:{used:number|null,limit:number,left:number|null}}>}
 */
export async function readUsageMeter(userId, projectId = null, now = new Date(), counters = { countToday: countTodayUsage, countTweaks: countProjectTweaks }, env = process.env) {
    const cfg = fairUseConfig(env);
    const real = Boolean(userId) && userId !== 'demo-user';
    const usedToday = real ? await counters.countToday(userId, 'generation', now) : 0;
    const out = { builds: { used: usedToday, limit: cfg.dailyGenerations, left: left(cfg.dailyGenerations, usedToday), resetsAt: nextUtcMidnight(now).toISOString() } };
    if (projectId) {
        const usedTweaks = real ? await counters.countTweaks(userId, projectId) : 0;
        out.tweaks = { used: usedTweaks, limit: cfg.tweaksPerProject, left: left(cfg.tweaksPerProject, usedTweaks) };
    }
    return out;
}
