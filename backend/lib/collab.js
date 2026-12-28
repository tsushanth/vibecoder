// Project collaboration (SPIKE, default OFF). The one place that answers "may this person do this to this project".
//
// Ownership is NOT stored here: a project's owner is always projects.creator_id. The members table only ever holds editors and
// viewers, so there is no row that could be edited, forged or deleted to take or remove ownership.
//
// Flag: PROJECT_COLLAB=on. Anything else (unset, "true", "1", "ON ") is off. Off means every function below does nothing and no
// request touches the database for collaboration: the routes keep their original "creator only" check byte for byte.
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { supabase as defaultClient } from '../config/database.js';
import { verifiedUserId } from './verifiedUser.js';
import { getMember, insertEvent } from './collabStore.js';

export const ROLES = Object.freeze(['owner', 'editor', 'viewer']);
export const INVITE_ROLES = Object.freeze(['editor', 'viewer']); // the only roles an invitation or a role change can name

// What each role may do, as data. An action that is not listed here is denied for everyone, including the owner (fail closed).
// Notes on the rows that are not obvious:
//  - tweak and revert redeploy the new bundle to the project's live URL when it is published (projects.routes.js), so an editor can
//    change a live site. First publish, unpublish, custom domains and secrets stay owner-only.
//  - read_private and fork are listed for completeness; today project reads are not gated by role and fork has no creator check.
export const ROLE_ACTIONS = Object.freeze({
    read_private: ['owner', 'editor', 'viewer'],
    fork: ['owner', 'editor', 'viewer'],
    tweak: ['owner', 'editor'],
    retry: ['owner', 'editor'],
    revert: ['owner', 'editor'],
    rename: ['owner', 'editor'],
    export_apk: ['owner', 'editor'],
    visibility: ['owner'],
    publish: ['owner'],
    unpublish: ['owner'],
    delete: ['owner'],
    export_source: ['owner'],
    domains: ['owner'],
    secrets: ['owner'],
    members_manage: ['owner'],
});

/** Seat and spam limits as data. Overridable with PROJECT_COLLAB_LIMITS (JSON); every value is clamped to HARD_MAX. */
export const DEFAULT_LIMITS = Object.freeze({
    maxActiveMembers: 5,       // editors + viewers who have accepted (seats); pending invitations count against it too
    maxPendingInvites: 10,
    invitesPerOwnerPerDay: 20, // across all of one owner's projects, revoked ones included
    invitesPerEmailPerDay: 3,  // to one address, across every project and owner
    inviteTtlDays: 7,
});
export const HARD_MAX = Object.freeze({ maxActiveMembers: 50, maxPendingInvites: 50, invitesPerOwnerPerDay: 100, invitesPerEmailPerDay: 10, inviteTtlDays: 30 });

export function collabLimits(env = process.env) {
    let over = {};
    try { const o = JSON.parse(env.PROJECT_COLLAB_LIMITS || '{}'); if (o && typeof o === 'object' && !Array.isArray(o)) over = o; } catch { over = {}; }
    const out = { ...DEFAULT_LIMITS };
    for (const k of Object.keys(DEFAULT_LIMITS)) {
        const v = over[k];
        if (Number.isInteger(v) && v >= (k === 'inviteTtlDays' ? 1 : 0)) out[k] = Math.min(v, HARD_MAX[k]);
    }
    return out;
}

export const collabEnabled = (env = process.env) => env.PROJECT_COLLAB === 'on';

// ---------- signed invitation token ----------
// v1.<invite id>.<project id>.<expiry unix s>.<nonce hex>.<hex HMAC-SHA256(key, "v1|id|project|exp|nonce")>
// The row stores only sha256(nonce): the token cannot be rebuilt from the database, a revoked, accepted or replaced invitation stops
// matching, and the signature binds the token to one invitation of one project. The key is COLLAB_INVITE_KEY (32+ characters) and
// nothing else: it is not WORKER_SECRET or any key another service holds, and without it nothing is signed or accepted.
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const TOKEN_FORMAT = new RegExp(`^v1\\.(${UUID})\\.(${UUID})\\.(\\d{1,12})\\.([0-9a-f]{32})\\.([0-9a-f]{64})$`);
const usableKey = (k) => typeof k === 'string' && k.length >= 32;
export const inviteKey = (env = process.env) => (usableKey(env.COLLAB_INVITE_KEY) ? env.COLLAB_INVITE_KEY : null);
const mac = (key, id, projectId, exp, nonce) => createHmac('sha256', key).update(`v1|${id}|${projectId}|${exp}|${nonce}`).digest('hex');
export const nonceHash = (nonce) => createHash('sha256').update(String(nonce)).digest('hex');

/** @returns {{token:string, nonceHash:string, expiresAt:Date}|null} null when there is no usable key. */
export function signInvite({ inviteId, projectId, expiresAt, key = inviteKey(), nonce = randomBytes(16).toString('hex') }) {
    if (!usableKey(key) || !inviteId || !projectId || !(expiresAt instanceof Date)) return null;
    const exp = Math.floor(expiresAt.getTime() / 1000);
    return { token: `v1.${inviteId}.${projectId}.${exp}.${nonce}.${mac(key, inviteId, projectId, exp, nonce)}`, nonceHash: nonceHash(nonce), expiresAt };
}

/** @returns {{inviteId:string, projectId:string, nonceHash:string}|null} null for anything malformed, forged or expired. */
export function verifyInvite(token, { key = inviteKey(), nowMs = Date.now() } = {}) {
    if (!usableKey(key) || typeof token !== 'string' || token.length > 400) return null;
    const m = TOKEN_FORMAT.exec(token);
    if (!m) return null;
    const [, id, projectId, expS, nonce, sig] = m;
    const given = Buffer.from(sig, 'hex'); const want = Buffer.from(mac(key, id, projectId, expS, nonce), 'hex');
    if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
    if (Number(expS) * 1000 <= nowMs) return null;
    return { inviteId: id, projectId, nonceHash: nonceHash(nonce) };
}

/** The link in the email. The token sits in the URL fragment so it is not sent to a server, logged or put in a Referer header by the page that opens it. */
export const inviteUrl = (token, base = process.env.WEB_APP_URL || 'https://vibebuild.cc') => `${String(base).replace(/\/+$/, '')}/invite#${token}`;

// ---------- the authorization helper ----------
/**
 * May `user` do `action` to `project`?
 * @param {{id:string, creator_id:string}} project
 * @param {{id:string, verified:boolean}} user  verified = this request carried this user's own valid access token (never a body userId)
 * @returns {Promise<{allowed:boolean, role:string|null, reason:string}>}
 * Flag off: the creator is allowed, everyone else is denied: the old check. Flag on: an ACTIVE editor or viewer row for this exact
 * (project, user) pair grants what ROLE_ACTIONS lists for the role. Fails closed on an unknown action, an unknown role, an unverified
 * caller and any database error.
 */
export async function canActOn(project, user, action, { client = defaultClient, env = process.env } = {}) {
    const deny = (reason, role = null) => ({ allowed: false, role, reason });
    if (!Object.hasOwn(ROLE_ACTIONS, action)) return deny('unknown_action');
    if (!project || typeof project.id !== 'string' || !project.id || typeof user?.id !== 'string' || !user.id) return deny('bad_input');
    if (project.creator_id === user.id) return { allowed: true, role: 'owner', reason: 'creator' };
    if (!collabEnabled(env)) return deny('collab_off');
    if (!user.verified) return deny('unverified'); // anonymous device ids and unproven ids never hold a membership
    let row;
    try { row = await getMember(client, project.id, user.id); } catch { return deny('lookup_failed'); }
    if (!row) return deny('not_member');
    if (!INVITE_ROLES.includes(row.role)) return deny('bad_role'); // a stray 'owner' (or any unknown) value grants nothing
    return ROLE_ACTIONS[action].includes(row.role) ? { allowed: true, role: row.role, reason: 'member' } : deny('role_too_low', row.role);
}

/**
 * What the project routes call, ONLY after their own `project.creator_id !== userId` test has already failed:
 *     if (project.creator_id !== userId && !(await collabAllows(req, project, userId, 'tweak'))) return res.status(403)...
 * Flag off: returns the plain value false at once (no await work, no database, no logging), so the route behaves as it always did.
 * Flag on: the caller must also hold their own valid token for exactly this id (the anonymous-device-id exemption does not apply to
 * members), and an allowed non-owner action is written to the audit trail first; if that write fails the action is refused.
 */
export function collabAllows(req, project, userId, action, deps = {}) {
    const env = deps.env || process.env;
    if (!collabEnabled(env)) return false;
    return judge(req, project, userId, action, deps);
}

async function judge(req, project, userId, action, { client = defaultClient, verifyUser = verifiedUserId, env = process.env } = {}) {
    try {
        const verified = (await verifyUser(req)) === userId;
        const r = await canActOn(project, { id: userId, verified }, action, { client, env });
        if (!r.allowed) return false;
        if (r.role !== 'owner') {
            const ok = await insertEvent(client, { project_id: project.id, actor_id: userId, event: 'member_action', detail: { action, role: r.role } });
            if (!ok) return false;
        }
        return true;
    } catch {
        return false;
    }
}
