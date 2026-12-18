// Who made each app, for the per-maker AI budget (vibe-proxy/makerBudget.js), and the pending "80% used" notices (migration 014).
// The owner is the VibeBuild account id (opaque, never an email). Lookups are cached per machine for `ttlMs`; a write clears this
// machine's entry, other machines see it within ttlMs.
import { MAKER_TIERS } from '../vibe-proxy/makerBudget.js';

export const OWNER_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
export const validOwner = (o) => typeof o === 'string' && OWNER_ID.test(o);
export const validTier = (t) => typeof t === 'string' && MAKER_TIERS.includes(t);

function cached(load, { ttlMs, now, max = 5000 }) {
    const m = new Map();
    return {
        async get(appId) {
            const hit = m.get(appId);
            if (hit && hit.exp > now()) return hit.v;
            const v = await load(appId);
            if (m.size >= max) m.clear();
            m.set(appId, { v, exp: now() + ttlMs });
            return v;
        },
        forget(appId) { m.delete(appId); },
        clear() { m.clear(); },
    };
}

export function createOwnerStore({ pool, ttlMs = 60_000, now = () => Date.now() }) {
    const cache = cached(async (appId) => {
        const r = await pool.query('select owner, tier from platform.app_owners where app_id = $1', [appId]);
        return r.rows[0] ? { owner: r.rows[0].owner, tier: r.rows[0].tier } : null;
    }, { ttlMs, now });
    return {
        get: (appId) => cache.get(appId),
        /** owner null removes it. The tier is the account's: every app of that owner moves to it. False for an unknown app. */
        async set(appId, owner, tier = 'free') {
            if (!(await pool.query('select 1 from platform.apps where app_id = $1', [appId])).rowCount) return false;
            if (owner === null) await pool.query('delete from platform.app_owners where app_id = $1', [appId]);
            else {
                await pool.query('insert into platform.app_owners (app_id, owner, tier) values ($1, $2, $3) on conflict (app_id) do update set owner = excluded.owner, tier = excluded.tier, updated_at = now()', [appId, owner, tier]);
                await pool.query('update platform.app_owners set tier = $2, updated_at = now() where owner = $1 and tier <> $2', [owner, tier]);
            }
            cache.clear(); // the tier of the owner's other apps may have changed too
            return true;
        },
    };
}

export function createWarningStore({ pool }) {
    return {
        async add({ owner, day, spentMicros, budgetMicros }) {
            await pool.query('insert into platform.maker_ai_warnings (owner, day, spent_micros, budget_micros) values ($1, $2, $3, $4) on conflict (owner, day) do nothing', [owner, day, spentMicros, budgetMicros]);
        },
        /** Not yet sent, from today or yesterday (UTC): an older notice is stale and never sent. */
        async pending(limit = 100) {
            const r = await pool.query("select owner, to_char(day, 'YYYY-MM-DD') as day, spent_micros, budget_micros from platform.maker_ai_warnings where sent_at is null and day >= (now() at time zone 'utc')::date - 1 order by created_at limit $1", [limit]);
            return r.rows.map((x) => ({ owner: x.owner, day: x.day, spentMicros: Number(x.spent_micros), budgetMicros: Number(x.budget_micros) }));
        },
        async ack(owner, day) {
            return (await pool.query('update platform.maker_ai_warnings set sent_at = now() where owner = $1 and day = $2 and sent_at is null', [owner, day])).rowCount > 0;
        },
    };
}

/** In-memory versions for tests. */
export function createMemoryOwnerStore() {
    const m = new Map();
    return {
        async get(appId) { return m.get(appId) ?? null; },
        async set(appId, owner, tier = 'free') {
            if (owner === null) { m.delete(appId); return true; }
            m.set(appId, { owner, tier });
            for (const [k, v] of m) if (v.owner === owner) m.set(k, { owner, tier });
            return true;
        },
    };
}

export function createMemoryWarningStore() {
    const m = new Map();
    return {
        rows: m,
        async add(w) { const k = `${w.owner}|${w.day}`; if (!m.has(k)) m.set(k, { ...w, sent: false }); },
        async pending() { return [...m.values()].filter((w) => !w.sent).map(({ sent, ...w }) => w); },
        async ack(owner, day) { const w = m.get(`${owner}|${day}`); if (!w || w.sent) return false; w.sent = true; return true; },
    };
}
