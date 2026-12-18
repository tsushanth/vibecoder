// Who may act as a user id that arrives in a request body. Project routes used to trust that id outright, and creator ids are
// public (every project lists its creator), so anyone could delete, rename, revert or tweak another person's project.
//
// Real accounts (a users row with an email, written only for a verified sign-in) must prove the id with their own access token.
// Anonymous device ids (the iOS app has no login) have nothing to protect and keep working without a token, as in auth.routes.js.
// Fails closed: if the account lookup errors, the caller is not let through.
import { supabase as defaultClient } from '../config/database.js';
import { verifiedUserId, lookupUser } from './verifiedUser.js';
import { costGuard } from './costGuard.js';
import { checkInternalAuth } from './internalAuth.js';

/** 'ok' | 'unauthenticated' (real account, no valid token) | 'forbidden' (token proves a different user, or no usable id) | 'unavailable' (strict only: the sign-in service could not be asked) */
// `strict` removes the anonymous-id exemption: only a verified token for the SAME id passes. Used by the routes that cost money
// when GENERATE_AUTH_MODE=enforce, because anyone can create an anonymous users row for a made-up id (POST /api/auth/register
// without a token), which would otherwise act as a fresh identity with its own quota.
export async function actorStatus(req, userId, { verifyUser = null, client = defaultClient, strict = false } = {}) {
    if (typeof userId !== 'string' || !userId) return 'forbidden';
    // Our own chat bots (Telegram, Slack, Google Chat) act for the person over loopback with a per-process signature that covers
    // this exact user id (lib/internalAuth.js), the same proof POST /generate already accepts. A forged or replayed header is 'invalid'
    // and falls through to the normal checks.
    if (checkInternalAuth(req, userId) === 'valid') return 'ok';
    if (strict && !verifyUser) {
        const r = await lookupUser(req);
        if (r.state === 'unavailable') return 'unavailable';
        return r.state === 'ok' ? (r.user.id === userId ? 'ok' : 'forbidden') : 'unauthenticated';
    }
    const verified = await (verifyUser || verifiedUserId)(req);
    if (verified) return verified === userId ? 'ok' : 'forbidden';
    if (strict) return 'unauthenticated';
    try {
        const { data: row, error } = await client.from('users').select('email').eq('user_id', userId).maybeSingle();
        if (error) return 'unauthenticated';
        return row?.email ? 'unauthenticated' : 'ok';
    } catch {
        return 'unauthenticated';
    }
}

/** Sends the 401/403 and returns true when the caller may not act as userId; returns false when the route may continue. */
export async function denyUnlessActor(req, res, userId, deps) {
    const status = await actorStatus(req, userId, deps);
    if (status === 'ok') return false;
    if (status === 'unavailable') { res.set('Retry-After', '5'); res.status(503).json({ error: 'We could not check your sign-in just now. Please try again in a moment.', code: 'auth_unavailable' }); return true; }
    if (status === 'unauthenticated') res.status(401).json({ error: 'Sign in again to do that.', code: 'auth_required' });
    else res.status(403).json({ error: 'You can only change your own projects.', code: 'identity_mismatch' });
    return true;
}

/** Report mode: what the strict (enforce) check WOULD say, recorded in the background as a would-block decision. Never affects the request. */
export function noteStrictIdentity(req, userId, kind, deps = {}) {
    actorStatus(req, userId, { ...deps, strict: true }).then((st) => {
        if (st !== 'ok') costGuard.note(kind, `would_${st === 'forbidden' ? 'identity_mismatch' : st === 'unavailable' ? 'auth_unavailable' : 'auth_required'}`, 'report', req);
    }).catch(() => {});
}

/**
 * For routes that spend money: strict (no anonymous ids) when the generate gate is in enforce mode. In report/off mode the check is
 * exactly the old one, and in report mode the strict verdict is also recorded as a would-block decision (so the rollout can be judged
 * from data for these routes too). `kind` names the route in that record.
 */
export async function denyUnlessCostActor(req, res, userId, deps = {}, kind = 'tweak', env = process.env) {
    const mode = String(env.GENERATE_AUTH_MODE ?? '').trim().toLowerCase();
    const denied = await denyUnlessActor(req, res, userId, { ...deps, strict: mode === 'enforce' });
    if (!denied && mode !== 'enforce' && mode !== 'off') noteStrictIdentity(req, userId, kind, deps);
    return denied;
}
