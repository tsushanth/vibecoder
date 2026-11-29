// Books the estimated provider cost of each verify call in a platform-wide daily counter, in report mode first.
//
// This mirrors backend/lib/costGuard.js (same mode words and defaults, same "the environment can only LOWER the ceiling that lives in code",
// same kill-switch semantics, booked estimates rather than metered spend) because the API's guard lives in a different process (the
// vibecoder-api Fly app) and this primitive runs inside vibe-proxy; sharing code or calling across would add a network dependency to an
// optional feature. The counters sit in the proxy's own limiter store (shared by all machines), next to the platform AI pool.
//
// Modes (VERIFY_BUDGET_MODE): off books nothing; report (default) books and counts and NEVER refuses for money; enforce refuses a call
// that would pass the ceiling. In every mode a provider call is never made when the kill switch is on. A store failure never blocks
// the app: the service answers "unknown" for that call (no provider spend happens without a booking in enforce mode).
import { killSwitchOn } from './config.js';

const DAY_TTL = 26 * 3600;
export const SPEND_KEY = (day) => `verifyspend:${day}`;

export function createSpendGuard({ limiterStore, getConfig, now = () => Date.now(), log = () => {} }) {
    const day = () => new Date(now()).toISOString().slice(0, 10);
    const stats = new Map();
    const count = (decision) => stats.set(decision, (stats.get(decision) || 0) + 1);

    return {
        /** @returns {Promise<{ok:true, booked:number, adjust:(actualMicros:number)=>Promise<void>}|{ok:false, reason:'paused'|'capacity'|'unavailable'}>} */
        async book({ kind, micros }) {
            const c = getConfig();
            if (killSwitchOn(c.killSwitchRaw)) { count('paused'); return { ok: false, reason: 'paused' }; }
            if (c.budgetMode === 'off' || !(micros > 0)) return { ok: true, booked: 0, adjust: async () => {} };
            const enforce = c.budgetMode === 'enforce';
            const key = SPEND_KEY(day());
            let total;
            try { total = await limiterStore.add(key, micros, DAY_TTL); }
            catch {
                count(enforce ? 'unavailable' : 'would_unavailable');
                try { log(`[verify-spend] store unusable${enforce ? ', call skipped' : ', allowing (report mode)'} kind=${kind}`); } catch { /* never throws */ }
                return enforce ? { ok: false, reason: 'unavailable' } : { ok: true, booked: 0, adjust: async () => {} };
            }
            if (total > c.dailyBudgetMicros) {
                count(enforce ? 'capacity' : 'would_capacity');
                try { log(`[verify-spend] mode=${c.budgetMode} decision=${enforce ? 'capacity' : 'would_capacity'} kind=${kind}`); } catch { /* never throws */ }
                if (enforce) { await limiterStore.add(key, -micros, DAY_TTL).catch(() => {}); return { ok: false, reason: 'capacity' }; }
            } else count('allowed');
            let settled = false;
            return {
                ok: true, booked: micros,
                // Replaces the up-front estimate with what the call actually used (never more than was booked; 0 gives it all back).
                async adjust(actual) {
                    if (settled) return; settled = true;
                    const refund = micros - Math.max(0, Math.min(micros, Math.round(actual)));
                    if (refund > 0) await limiterStore.add(key, -refund, DAY_TTL).catch(() => {});
                },
            };
        },
        async snapshot() {
            const c = getConfig();
            let bookedMicros = null;
            try { bookedMicros = await limiterStore.get(SPEND_KEY(day())); } catch { /* unknown */ }
            return { mode: c.budgetMode, killSwitch: killSwitchOn(c.killSwitchRaw), ceilingMicros: c.dailyBudgetMicros, bookedMicros, decisions: Object.fromEntries(stats) };
        },
    };
}
