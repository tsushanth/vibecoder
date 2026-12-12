// Project collaboration routes (SPIKE, default OFF: PROJECT_COLLAB=on turns them on; off, every path below falls through exactly as if
// it did not exist). Mounted at /api/projects.
//   GET    /shared-with-me                         projects the caller is an active editor or viewer of
//   GET    /:id/members                            OWNER: members and pending invitations
//   GET    /:id/members/me                         the caller's own role in the project (null for a stranger)
//   POST   /:id/members/invitations                OWNER: {email, role: editor|viewer}; emails a signed link
//   DELETE /:id/members/invitations/:invitationId  OWNER: cancel a pending invitation
//   POST   /:id/members/accept                     {token}: the signed-in invitee confirms (a GET never changes anything)
//   PATCH  /:id/members/:memberId                  OWNER: {role}
//   DELETE /:id/members/:memberId                  OWNER removes a member; a member may remove themself
// Identity is ONLY the caller's verified access token (lib/verifiedUser.js); a userId in the body, query or headers is never read, so
// anonymous device ids cannot own, invite or collaborate. A project that is not the caller's, or does not exist, answers the same 404.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { supabase as defaultSupabase } from '../config/database.js';
import { lookupUser } from '../lib/verifiedUser.js';
import { rateLimitKey } from '../lib/clientIp.js';
import { collabEnabled, collabLimits, signInvite, verifyInvite, inviteUrl, inviteKey, INVITE_ROLES } from '../lib/collab.js';
import { getMember, getInvite, listRows, activeByEmail, countRows, insertInvite, transition, setRole, sharedProjectIds, emailDigest, insertEvent } from '../lib/collabStore.js';

const UUID_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const DAY_MS = 24 * 3600_000;

/** Placeholder until the email module exists: sends nothing. Replace with the real sender; it gets the link and must not log it. */
export async function stubSendInvitation() { return { sent: false, reason: 'mailer_not_configured' }; }

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createCollaborationRouter({ supabase = defaultSupabase, lookup = lookupUser, sendInvitation = stubSendInvitation, env = process.env, log = console.error, now = () => Date.now(), maxPerMinute = 60 } = {}) {
    const router = express.Router();
    const fail = (res, op, e) => { log(`[collab] ${op} failed: ${e?.message || 'error'}`); return res.status(503).json({ error: 'collab_unavailable' }); };

    // Off: this router does not exist. The request goes on to the next router as it did before.
    router.use((req, res, next) => (collabEnabled(env) ? next() : next('router')));
    // Everything below applies ONLY to this router's own paths: every other /api/projects request (including the unauthenticated reads)
    // passes straight through to the projects router untouched, flag on or off.
    const MINE = ['/shared-with-me', '/:id/members'];
    router.use(MINE, rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: maxPerMinute, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } }));
    router.use(MINE, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

    // Who is calling: only a verified token counts. Sets req.collabUser = { id, email, emailVerified }.
    router.use(MINE, async (req, res, next) => {
        const r = await lookup(req);
        if (r.state === 'unavailable') { res.set('Retry-After', '5'); return res.status(503).json({ error: 'auth_unavailable' }); }
        if (r.state !== 'ok') return res.status(401).json({ error: 'unauthorized' });
        const u = r.user;
        req.collabUser = { id: u.id, email: typeof u.email === 'string' ? u.email.trim().toLowerCase() : null, emailVerified: Boolean(u.email_confirmed_at || u.confirmed_at) };
        next();
    });

    // Loads the project and the caller's relation to it. Strangers and missing projects both get 404.
    async function load(req, res, { ownerOnly }) {
        const id = req.params.id;
        if (!UUID_ID.test(id)) { res.status(404).json({ error: 'not_found' }); return null; }
        const { data: project, error } = await supabase.from('projects').select('id, title, creator_id').eq('id', id).maybeSingle();
        if (error) { fail(res, 'project_lookup', error); return null; }
        if (!project) { res.status(404).json({ error: 'not_found' }); return null; }
        const uid = req.collabUser.id;
        if (project.creator_id === uid) return { project, role: 'owner' };
        let member = null;
        try { member = await getMember(supabase, id, uid); } catch (e) { fail(res, 'member_lookup', e); return null; }
        if (!member) { res.status(404).json({ error: 'not_found' }); return null; }
        if (ownerOnly) { res.status(403).json({ error: 'forbidden' }); return null; }
        return { project, role: member.role, member };
    }
    const audit = (project, actor, event, subject, detail) => insertEvent(supabase, { project_id: project.id, actor_id: actor, event, subject, detail }).then((ok) => { if (!ok) log(`[collab] audit write failed event=${event}`); });
    const view = (r) => ({ id: r.id, userId: r.user_id || null, email: r.invited_email, role: r.role, status: r.status, createdAt: r.created_at, expiresAt: r.status === 'pending' ? r.expires_at : null });

    router.get('/shared-with-me', async (req, res) => {
        try {
            const rows = await sharedProjectIds(supabase, req.collabUser.id);
            if (!rows.length) return res.json({ success: true, projects: [] });
            const { data, error } = await supabase.from('projects').select('id, title, project_type, updated_at').in('id', rows.map((r) => r.project_id));
            if (error) throw error;
            const role = new Map(rows.map((r) => [r.project_id, r.role]));
            res.json({ success: true, projects: (data || []).map((p) => ({ id: p.id, title: p.title, projectType: p.project_type, updatedAt: p.updated_at, role: role.get(p.id) })) });
        } catch (e) { fail(res, 'shared', e); }
    });

    router.get('/:id/members/me', async (req, res) => {
        const ctx = await load(req, res, { ownerOnly: false });
        if (ctx) res.json({ success: true, role: ctx.role });
    });

    router.get('/:id/members', async (req, res) => {
        const ctx = await load(req, res, { ownerOnly: true });
        if (!ctx) return;
        try { res.json({ success: true, limits: collabLimits(env), members: (await listRows(supabase, ctx.project.id)).map(view) }); } catch (e) { fail(res, 'list', e); }
    });

    router.post('/:id/members/invitations', async (req, res) => {
        const ctx = await load(req, res, { ownerOnly: true });
        if (!ctx) return;
        const { project } = ctx; const me = req.collabUser; const L = collabLimits(env);
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const role = req.body?.role;
        if (!email || email.length > 254 || !EMAIL.test(email)) return res.status(400).json({ error: 'invalid_email' });
        if (!INVITE_ROLES.includes(role)) return res.status(400).json({ error: 'invalid_role' }); // 'owner' is not invitable
        if (email === me.email) return res.status(400).json({ error: 'cannot_invite_self' });
        const key = inviteKey(env);
        if (!key) return res.status(503).json({ error: 'collab_not_configured' });
        try {
            const since = new Date(now() - DAY_MS).toISOString();
            if (await activeByEmail(supabase, project.id, email)) return res.status(409).json({ error: 'already_member' });
            const [seats, pending, byOwner, byEmail] = await Promise.all([
                countRows(supabase, { eq: [['project_id', project.id]], inList: ['status', ['active', 'pending']] }),
                countRows(supabase, { eq: [['project_id', project.id], ['status', 'pending']] }),
                countRows(supabase, { eq: [['invited_by', me.id]], since }),
                countRows(supabase, { eq: [['invited_email', email]], since }),
            ]);
            if (seats >= L.maxActiveMembers) return res.status(409).json({ error: 'seat_limit', limit: L.maxActiveMembers });
            if (pending >= L.maxPendingInvites) return res.status(429).json({ error: 'too_many_pending' });
            if (byOwner >= L.invitesPerOwnerPerDay) return res.status(429).json({ error: 'invite_limit' });
            if (byEmail >= L.invitesPerEmailPerDay) return res.status(429).json({ error: 'invite_limit' });

            const id = randomUUID();
            const expiresAt = new Date(now() + L.inviteTtlDays * DAY_MS);
            const signed = signInvite({ inviteId: id, projectId: project.id, expiresAt, key });
            if (!signed) return res.status(503).json({ error: 'collab_not_configured' });
            const ins = await insertInvite(supabase, { id, project_id: project.id, user_id: null, invited_email: email, role, status: 'pending', invited_by: me.id, token_hash: signed.nonceHash, expires_at: expiresAt.toISOString() });
            if (ins.duplicate) return res.status(409).json({ error: 'already_invited' });
            await audit(project, me.id, 'invited', emailDigest(email), { role, invitation: id });
            let sent = false;
            try { sent = Boolean((await sendInvitation({ to: email, projectTitle: project.title, link: inviteUrl(signed.token, env.WEB_APP_URL), expiresAt }))?.sent); } catch { sent = false; }
            res.status(201).json({ success: true, invitation: view(ins.row), emailSent: sent }); // the link itself is never returned
        } catch (e) { fail(res, 'invite', e); }
    });

    router.delete('/:id/members/invitations/:invitationId', async (req, res) => {
        const ctx = await load(req, res, { ownerOnly: true });
        if (!ctx) return;
        if (!UUID_ID.test(req.params.invitationId)) return res.status(404).json({ error: 'not_found' });
        try {
            const t = await transition(supabase, ctx.project.id, req.params.invitationId, 'pending', { status: 'revoked', token_hash: null });
            if (!t.row) return res.status(404).json({ error: 'not_found' });
            await audit(ctx.project, req.collabUser.id, 'revoked', emailDigest(t.row.invited_email), { invitation: t.row.id });
            res.json({ success: true });
        } catch (e) { fail(res, 'revoke', e); }
    });

    // One generic answer for every way a token can be wrong, so a probe learns nothing about which part failed.
    const badInvite = (res) => res.status(404).json({ error: 'invalid_invitation' });
    router.post('/:id/members/accept', async (req, res) => {
        const me = req.collabUser;
        const v = verifyInvite(req.body?.token, { key: inviteKey(env), nowMs: now() });
        if (!v || v.projectId.toLowerCase() !== String(req.params.id).toLowerCase()) return badInvite(res);
        if (!me.email || !me.emailVerified) return res.status(403).json({ error: 'verified_email_required' });
        try {
            const row = await getInvite(supabase, v.projectId, v.inviteId);
            if (!row || row.status !== 'pending' || !row.token_hash || !same(row.token_hash, v.nonceHash) || new Date(row.expires_at).getTime() <= now()) return badInvite(res);
            if (row.invited_email !== me.email) return res.status(403).json({ error: 'wrong_account' });
            const { data: project, error: pe } = await supabase.from('projects').select('id, creator_id').eq('id', v.projectId).maybeSingle();
            if (pe) throw pe;
            if (!project) return badInvite(res);
            if (project.creator_id === me.id) return res.status(409).json({ error: 'already_owner' });
            const L = collabLimits(env);
            const seats = await countRows(supabase, { eq: [['project_id', v.projectId], ['status', 'active']] });
            if (seats >= L.maxActiveMembers) return res.status(409).json({ error: 'seat_limit' });
            const t = await transition(supabase, v.projectId, v.inviteId, 'pending', { status: 'active', user_id: me.id, token_hash: null, accepted_at: new Date(now()).toISOString() });
            if (t.conflict) return res.status(409).json({ error: 'already_member' });
            if (!t.row) return badInvite(res); // lost a race with a revoke or a second accept
            await audit(project, me.id, 'accepted', emailDigest(row.invited_email), { role: t.row.role, invitation: row.id });
            res.json({ success: true, projectId: v.projectId, role: t.row.role });
        } catch (e) { fail(res, 'accept', e); }
    });

    router.patch('/:id/members/:memberId', async (req, res) => {
        const ctx = await load(req, res, { ownerOnly: true });
        if (!ctx) return;
        const role = req.body?.role;
        if (!INVITE_ROLES.includes(role)) return res.status(400).json({ error: 'invalid_role' });
        if (!UUID_ID.test(req.params.memberId)) return res.status(404).json({ error: 'not_found' });
        try {
            const row = await setRole(supabase, ctx.project.id, req.params.memberId, role);
            if (!row) return res.status(404).json({ error: 'not_found' });
            await audit(ctx.project, req.collabUser.id, 'role_changed', row.user_id, { role });
            res.json({ success: true, member: view(row) });
        } catch (e) { fail(res, 'role', e); }
    });

    router.delete('/:id/members/:memberId', async (req, res) => {
        const ctx = await load(req, res, { ownerOnly: false });
        if (!ctx) return;
        if (!UUID_ID.test(req.params.memberId)) return res.status(404).json({ error: 'not_found' });
        try {
            const row = await getInvite(supabase, ctx.project.id, req.params.memberId);
            if (!row || row.status !== 'active') return res.status(404).json({ error: 'not_found' });
            const self = row.user_id === req.collabUser.id;
            if (ctx.role !== 'owner' && !self) return res.status(403).json({ error: 'forbidden' }); // a member can only remove themself
            const t = await transition(supabase, ctx.project.id, row.id, 'active', { status: 'removed' });
            if (!t.row) return res.status(404).json({ error: 'not_found' });
            await audit(ctx.project, req.collabUser.id, self ? 'left' : 'removed', row.user_id, {});
            res.json({ success: true });
        } catch (e) { fail(res, 'remove', e); }
    });

    return router;
}
