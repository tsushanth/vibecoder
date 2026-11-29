// The user id Supabase Auth vouches for in the caller's access token. Routes that guard secrets must use this and nothing
// from the request body or query.
import { createHash } from 'node:crypto';
import { supabase as defaultClient } from '../config/database.js';

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{1,4096})$/;

// A short cache (default client only): the same valid token is not looked up again for 30 s, so a revoked or expired token is at most
// 30 s late. A refused token is remembered for 10 s; a failed lookup (Supabase down or slow) is never remembered.
const CACHE_MS = 30_000; const CACHE_MAX = 2000;
const cache = new Map(); // sha256(token) -> { user, until }
// A refused token is also remembered, for 10 s: a script replaying junk tokens costs one Supabase lookup per token, not one per request.
const NEGATIVE_MS = 10_000;
const keyOf = (t) => createHash('sha256').update(t).digest('hex');
/** Tests only. */
export function _clearAuthCache() { cache.clear(); }

/** What the token's own claims say, when it is a JWT (it was already verified by Supabase: this only checks WHO it was issued for). */
export function tokenClaims(token) {
    try {
        const p = token.split('.');
        if (p.length !== 3) return null;
        const o = JSON.parse(Buffer.from(p[1], 'base64url').toString('utf8'));
        return o && typeof o === 'object' ? o : null;
    } catch { return null; }
}

/** False when the claims name another audience or another issuer than this project's auth server. Non-JWT tokens pass (Supabase already vetted them). */
export function claimsAcceptable(claims, env = process.env) {
    if (!claims) return true;
    if (claims.aud !== undefined) {
        const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        if (!aud.includes('authenticated')) return false;
    }
    const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
    if (base && typeof claims.iss === 'string' && !claims.iss.startsWith(`${base}/auth/v1`)) return false;
    return true;
}

/**
 * Looks the caller up and says what happened, so callers can tell "not signed in" from "Supabase is having a bad minute".
 * @returns {Promise<{state:'none'|'invalid'|'unavailable'|'ok', user?:object}>}
 *   none = no bearer token; invalid = the token was refused (or belongs to another audience/project); unavailable = the lookup itself
 *   failed (network, 5xx): retryable, NOT the caller's fault; ok = user.id is verified.
 */
export async function lookupUser(req, client = defaultClient, env = process.env) {
    const m = BEARER.exec(req?.headers?.authorization || '');
    if (!m) return { state: 'none' };
    if (typeof client?.auth?.getUser !== 'function') return { state: 'unavailable' };
    const useCache = client === defaultClient;
    const k = useCache ? keyOf(m[1]) : null;
    if (k) { const hit = cache.get(k); if (hit && hit.until > Date.now()) return hit.refused ? { state: 'invalid' } : { state: 'ok', user: hit.user }; if (hit) cache.delete(k); }
    try {
        const { data, error } = await client.auth.getUser(m[1]);
        if (error) {
            const status = Number(error.status);
            // 429 (rate limited) and 408 are the sign-in service saying "not now", not "this token is bad": retryable, never a 401.
            const down = error.name === 'AuthRetryableFetchError' || status === 0 || status >= 500 || status === 429 || status === 408;
            if (!down && k) { cache.set(k, { refused: true, until: Date.now() + NEGATIVE_MS }); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }
            return { state: down ? 'unavailable' : 'invalid' };
        }
        const user = data?.user;
        if (typeof user?.id !== 'string' || !user.id) return { state: 'invalid' };
        if (!claimsAcceptable(tokenClaims(m[1]), env)) return { state: 'invalid' };
        if (k) { cache.set(k, { user, until: Date.now() + CACHE_MS }); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }
        return { state: 'ok', user };
    } catch {
        return { state: 'unavailable' };
    }
}

/** Returns the verified Supabase auth user (an object with a string id) or null. Never reads req.body or req.query. */
export async function verifiedUser(req, client = defaultClient) {
    const r = await lookupUser(req, client);
    return r.state === 'ok' ? r.user : null;
}

/** Returns the verified user id (string) or null. Never reads req.body or req.query. */
export async function verifiedUserId(req, client = defaultClient) {
    return (await verifiedUser(req, client))?.id ?? null;
}
