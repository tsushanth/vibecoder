// The app's maker: the person who made the app in VibeBuild. The VibeBuild backend tells the proxy the maker's sign-in address for each
// app it registers (admin route POST /admin/apps/:app/maker). Only a keyed hash of the address is kept, bound to the app, so the table
// never holds an address and a hash from one app means nothing for another. When that address signs in to the app (emailed code, link or
// Google), the session carries maker: true; admin views in a generated app check it (vibe.auth.isMaker()), and the `maker_write` table
// level and the maker's in-app read of `inbox` tables are enforced on the server from it, never from the browser.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { deriveAppKey } from './keys.js';

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

export function makerTag(masterKey, appId, email) {
    const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!EMAIL.test(e)) return null;
    return createHmac('sha256', deriveAppKey(masterKey, appId, 'vibe-app-maker-v1')).update(e).digest();
}

export function isMakerTag(masterKey, appId, email, tag) {
    if (!Buffer.isBuffer(tag) || tag.length !== 32) return false;
    const mine = makerTag(masterKey, appId, email);
    return !!mine && timingSafeEqual(mine, tag);
}

/** Postgres side: one row per app with a maker. */
export function createMakerStore({ pool }) {
    return {
        async get(appId) {
            const r = await pool.query('select maker_tag from platform.app_makers where app_id = $1', [appId]);
            return r.rows[0] ? Buffer.from(r.rows[0].maker_tag) : null;
        },
        /** tag null removes the maker. False for an unknown app. */
        async set(appId, tag) {
            if (!(await pool.query('select 1 from platform.apps where app_id = $1', [appId])).rowCount) return false;
            if (tag === null) await pool.query('delete from platform.app_makers where app_id = $1', [appId]);
            else await pool.query('insert into platform.app_makers (app_id, maker_tag) values ($1, $2) on conflict (app_id) do update set maker_tag = excluded.maker_tag, updated_at = now()', [appId, tag]);
            return true;
        },
    };
}

/** In-memory store for tests. */
export function createMemoryMakerStore() {
    const m = new Map();
    return { async get(appId) { return m.get(appId) ?? null; }, async set(appId, tag) { if (tag === null) m.delete(appId); else m.set(appId, tag); return true; } };
}
