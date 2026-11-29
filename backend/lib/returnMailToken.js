// Signed tokens for the one-way return emails: the one-click unsubscribe link, the tracked click link, and the check of the mail
// provider's webhook signature. Dependency-free (node:crypto).
//
//   token = base64url(JSON payload) "." base64url(HMAC-SHA256(secret, purpose + ":" + base64url(payload)))
//
// The purpose is part of what is signed, so an unsubscribe token never verifies as a click token and the other way round. The secret
// (RETURN_MAIL_SECRET) has no default and must be long: a missing or short one throws on signing and fails verification, so a link
// can never be issued unsigned or weakly signed. An unsubscribe token has no expiry on purpose (an old email must still work); a
// click token expires after 90 days. Payloads hold only ids and closed words: no email address, no app name.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { RETURN_CAMPAIGNS } from './appEvents.js';

export const MIN_SECRET_LENGTH = 32;
export const CLICK_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const DESTINATIONS = Object.freeze(['project', 'home']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TOKEN = 400;

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const usable = (secret) => typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH;
const mac = (secret, purpose, body) => createHmac('sha256', secret).update(`vb-return-mail:v1:${purpose}:${body}`).digest();

function seal(secret, purpose, payload) {
    if (!usable(secret)) throw new Error(`return mail: the signing secret is missing or shorter than ${MIN_SECRET_LENGTH} characters`);
    const body = b64(JSON.stringify(payload));
    return `${body}.${b64(mac(secret, purpose, body))}`;
}

function open(secret, purpose, token) {
    try {
        if (!usable(secret) || typeof token !== 'string' || token.length > MAX_TOKEN) return null;
        const parts = token.split('.');
        if (parts.length !== 2) return null;
        const given = Buffer.from(parts[1], 'base64url');
        const want = mac(secret, purpose, parts[0]);
        if (given.length !== want.length || b64(given) !== parts[1] || !timingSafeEqual(given, want)) return null; // one canonical spelling per token
        const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        return payload && typeof payload === 'object' ? payload : null;
    } catch { return null; }
}

const needUser = (userId) => { if (typeof userId !== 'string' || !UUID.test(userId)) throw new Error('return mail: a user id (uuid) is required'); };

export function signUnsubscribe(secret, userId) {
    needUser(userId);
    return seal(secret, 'unsub', { k: 'u', u: userId.toLowerCase() });
}

export function verifyUnsubscribe(secret, token) {
    const p = open(secret, 'unsub', token);
    return p && p.k === 'u' && typeof p.u === 'string' && UUID.test(p.u) ? { ok: true, userId: p.u } : { ok: false };
}

export function signClick(secret, { userId, campaign, dest, projectId, now = Date.now() }) {
    needUser(userId);
    if (!RETURN_CAMPAIGNS.includes(campaign)) throw new Error('return mail: unknown campaign');
    if (!DESTINATIONS.includes(dest)) throw new Error('return mail: unknown dest');
    if (dest === 'project' && !(typeof projectId === 'string' && UUID.test(projectId))) throw new Error('return mail: a project link needs a project id (uuid)');
    return seal(secret, 'click', { k: 'c', u: userId.toLowerCase(), c: campaign, d: dest, ...(dest === 'project' && { p: projectId.toLowerCase() }), e: now + CLICK_TTL_MS });
}

export function verifyClick(secret, token, now = Date.now()) {
    const p = open(secret, 'click', token);
    if (!p || p.k !== 'c' || !(typeof p.e === 'number' && p.e > now)) return { ok: false };
    if (!(typeof p.u === 'string' && UUID.test(p.u)) || !RETURN_CAMPAIGNS.includes(p.c) || !DESTINATIONS.includes(p.d)) return { ok: false };
    if (p.d === 'project' && !(typeof p.p === 'string' && UUID.test(p.p))) return { ok: false };
    return { ok: true, userId: p.u, campaign: p.c, dest: p.d, ...(p.d === 'project' && { projectId: p.p }) };
}

const WEBHOOK_TOLERANCE_S = 5 * 60;

/** Svix-style webhook signature: HMAC-SHA256 of `${id}.${timestamp}.${rawBody}` with the base64 key after "whsec_"; any listed v1 signature may match. */
export function verifySvixSignature({ secret, headers, rawBody, nowMs = Date.now() }) {
    try {
        if (typeof secret !== 'string' || !secret.startsWith('whsec_') || secret.length < 12) return false;
        const id = headers?.['svix-id'], ts = headers?.['svix-timestamp'], sigs = headers?.['svix-signature'];
        if (typeof id !== 'string' || typeof ts !== 'string' || typeof sigs !== 'string' || !/^\d{9,12}$/.test(ts)) return false;
        if (Math.abs(nowMs / 1000 - Number(ts)) > WEBHOOK_TOLERANCE_S) return false;
        const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
        const want = createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${ts}.${body}`).digest();
        return sigs.split(' ').some((entry) => {
            const [version, sig] = entry.split(',');
            if (version !== 'v1' || !sig) return false;
            const given = Buffer.from(sig, 'base64');
            return given.length === want.length && timingSafeEqual(given, want);
        });
    } catch { return false; }
}
