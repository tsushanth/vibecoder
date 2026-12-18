// Signed tokens for the links in next-step notifications: one-click "stop all" and "stop for this project" (no login) and the tap/open
// record. HMAC-SHA256 over a small JSON payload; the secret comes from NEXT_STEPS_TOKEN_SECRET on every call and has NO default, so a
// missing or short secret refuses instead of producing weakly signed links.
//
// Payload: { v: 1, s: scope, u: user id, p?: project id, n?: notification id, exp: unix seconds }.
//   scope 'all'  : turn the account switch off (the email's unsubscribe link).
//   scope 'proj' : turn one project's switch off.
//   scope 'open' : the person tapped the notification or the email button for notification n.
// A token only does what its scope says, so a stop link cannot be replayed as an open record or the other way round.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MIN_SECRET_LENGTH = 32;
export const SCOPES = Object.freeze(['all', 'proj', 'open']);
// Stop links stay valid for a year (an email can be opened late); an open record only matters soon after the send.
export const TTL_SECONDS = Object.freeze({ all: 365 * 86400, proj: 365 * 86400, open: 45 * 86400 });
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TokenError extends Error {
    constructor(code) { super(code); this.code = code; }
}

function secretFrom(env) {
    const s = env.NEXT_STEPS_TOKEN_SECRET;
    if (typeof s !== 'string' || s.length < MIN_SECRET_LENGTH) throw new TokenError('no_secret');
    return s;
}
const mac = (secret, body) => createHmac('sha256', secret).update(body).digest();
const b64 = (buf) => Buffer.from(buf).toString('base64url');

/** True when NEXT_STEPS_TOKEN_SECRET is set and long enough. */
export const tokensConfigured = (env = process.env) => typeof env.NEXT_STEPS_TOKEN_SECRET === 'string' && env.NEXT_STEPS_TOKEN_SECRET.length >= MIN_SECRET_LENGTH;

/** @returns {string} `<payload>.<signature>`, URL safe. Throws TokenError('no_secret' | 'bad_input'). */
export function signToken({ scope, userId, projectId, notificationId, now = Date.now(), ttlSeconds, env = process.env }) {
    const secret = secretFrom(env);
    if (!SCOPES.includes(scope) || !ID.test(String(userId ?? ''))) throw new TokenError('bad_input');
    if ((scope === 'proj' || scope === 'open') && !UUID.test(String(projectId ?? ''))) throw new TokenError('bad_input');
    if (scope === 'open' && !UUID.test(String(notificationId ?? ''))) throw new TokenError('bad_input');
    const payload = { v: 1, s: scope, u: userId, ...(projectId && { p: projectId }), ...(notificationId && { n: notificationId }), exp: Math.floor(now / 1000) + (ttlSeconds ?? TTL_SECONDS[scope]) };
    const body = b64(JSON.stringify(payload));
    return `${body}.${b64(mac(secret, body))}`;
}

/** @returns {{scope, userId, projectId?, notificationId?, exp}} Throws TokenError('no_secret' | 'malformed' | 'bad_signature' | 'expired' | 'wrong_scope'). */
export function verifyToken(token, { scope, now = Date.now(), env = process.env } = {}) {
    const secret = secretFrom(env);
    if (typeof token !== 'string' || token.length > 1024) throw new TokenError('malformed');
    const parts = token.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) throw new TokenError('malformed');
    const given = Buffer.from(parts[1], 'base64url');
    const want = mac(secret, parts[0]);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new TokenError('bad_signature');
    let p;
    try { p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { throw new TokenError('malformed'); }
    if (!p || p.v !== 1 || !SCOPES.includes(p.s) || !ID.test(String(p.u ?? '')) || !Number.isInteger(p.exp)) throw new TokenError('malformed');
    if (p.exp * 1000 <= now) throw new TokenError('expired');
    if (scope && p.s !== scope) throw new TokenError('wrong_scope');
    return { scope: p.s, userId: p.u, ...(p.p && { projectId: p.p }), ...(p.n && { notificationId: p.n }), exp: p.exp };
}
