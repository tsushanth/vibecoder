import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { createCollabDb } from '../helpers/collabFakeDb.mjs';
import { createCollaborationRouter } from '../../routes/collaboration.routes.js';
import { signInvite } from '../../lib/collab.js';

// The collaboration routes against an in-memory database. Identity comes from `tok-<name>` tokens (see ACCOUNTS); the mailer is a capture.
const KEY = 'k'.repeat(40);
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const GHOST = '99999999-9999-4999-8999-999999999999';
const ACCOUNTS = {
    owner: { id: 'owner', email: 'owner@example.com', email_confirmed_at: '2026-01-01' },
    owner2: { id: 'owner2', email: 'owner2@example.com', email_confirmed_at: '2026-01-01' },
    ann: { id: 'ann', email: 'ann@example.com', email_confirmed_at: '2026-01-01' },
    bob: { id: 'bob', email: 'bob@example.com', email_confirmed_at: '2026-01-01' },
    cat: { id: 'cat', email: 'cat@example.com', email_confirmed_at: '2026-01-01' },
    mallory: { id: 'mallory', email: 'mallory@example.com', email_confirmed_at: '2026-01-01' },
    unverified: { id: 'unverified', email: 'ann@example.com', email_confirmed_at: null },
    noemail: { id: 'noemail', email: null, email_confirmed_at: '2026-01-01' },
};
let db, mails, lookupState, clock, srv, env, lookups;
const lookup = async (req) => {
    lookups++;
    if (lookupState === 'unavailable') return { state: 'unavailable' };
    const m = /^Bearer tok-([a-z0-9]+)$/.exec(req.headers.authorization || '');
    if (!m) return { state: req.headers.authorization ? 'invalid' : 'none' };
    return ACCOUNTS[m[1]] ? { state: 'ok', user: { ...ACCOUNTS[m[1]] } } : { state: 'invalid' };
};
const SENTINEL = 'reached-projects-router';

before(async () => {
    const app = express(); app.use(express.json());
    app.use('/api/projects', (req, res, next) => createCollaborationRouter({ supabase: db.client, lookup, env, now: () => clock, log: () => {}, maxPerMinute: 100000, sendInvitation: async (m) => { mails.push(m); return { sent: true }; } })(req, res, next));
    app.use('/api/projects', (req, res) => res.status(404).json({ sentinel: SENTINEL })); // stands in for the projects router
    srv = await listen(app);
});
after(async () => { await srv.close(); });
beforeEach(() => {
    db = createCollabDb({ projects: [{ id: P1, title: 'Bakery', creator_id: 'owner' }, { id: P2, title: 'Other', creator_id: 'owner2' }] });
    mails = []; lookupState = 'ok'; clock = Date.now(); lookups = 0;
    env = { PROJECT_COLLAB: 'on', COLLAB_INVITE_KEY: KEY, WEB_APP_URL: 'https://vibebuild.cc' };
});

const call = async (method, path, who, body) => {
    const r = await fetch(`${srv.base}/api/projects${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer tok-${who}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text };
};
const invite = (who, project, email, role = 'editor', extra = {}) => call('POST', `/${project}/members/invitations`, who, { email, role, ...extra });
const tokenFromMail = (i = mails.length - 1) => mails[i].link.split('#')[1];
const accept = (who, project, token) => call('POST', `/${project}/members/accept`, who, { token });
// invites `email` to P1 and has the matching account accept
async function member(name, role = 'editor', project = P1, owner = project === P1 ? 'owner' : 'owner2') {
    const r = await invite(owner, project, ACCOUNTS[name].email, role); assert.equal(r.status, 201, r.text);
    const a = await accept(name, project, tokenFromMail()); assert.equal(a.status, 200, a.text);
    return db.members.find((m) => m.user_id === name && m.project_id === project);
}

// ---------- off: the router does not exist ----------
test('flag off: every collaboration path falls through to the next router, with no sign-in lookup and no database call', async () => {
    for (const off of [{}, { PROJECT_COLLAB: 'true' }, { PROJECT_COLLAB: 'off' }]) {
        Object.keys(env).forEach((k) => delete env[k]); Object.assign(env, off, { COLLAB_INVITE_KEY: KEY });
        for (const [m, p, b] of [['GET', '/shared-with-me'], ['GET', `/${P1}/members`], ['GET', `/${P1}/members/me`], ['POST', `/${P1}/members/invitations`, { email: 'a@example.com', role: 'editor' }], ['DELETE', `/${P1}/members/invitations/${GHOST}`], ['POST', `/${P1}/members/accept`, { token: 'x' }], ['PATCH', `/${P1}/members/${GHOST}`, { role: 'viewer' }], ['DELETE', `/${P1}/members/${GHOST}`]]) {
            const r = await call(m, p, 'owner', b);
            assert.deepEqual([r.status, r.json?.sentinel], [404, SENTINEL], `${m} ${p}`);
        }
    }
    assert.equal(lookups, 0); assert.deepEqual(db.queries, []); assert.deepEqual(mails, []);
});

test('flag on: requests for every other project path (public reads, tweak and the rest) pass through untouched: no sign-in demanded, no lookup', async () => {
    for (const [m, p] of [['GET', `/${P1}`], ['GET', '/browse'], ['POST', `/${P1}/tweak`], ['GET', `/${P1}/versions`], ['DELETE', `/${P1}`], ['GET', `/${P1}/memberships`]]) {
        const r = await call(m, p, null, m === 'GET' ? undefined : {});
        assert.deepEqual([r.status, r.json?.sentinel], [404, SENTINEL], `${m} ${p}`);
    }
    assert.equal(lookups, 0); assert.deepEqual(db.queries, []);
});

// ---------- identity ----------
test('no token, a bad token, and a body userId are all turned away (401); a sign-in outage is 503; nothing is written', async () => {
    for (const [m, p, b] of [['GET', '/shared-with-me'], ['GET', `/${P1}/members`], ['POST', `/${P1}/members/invitations`, { email: 'a@example.com', role: 'editor', userId: 'owner' }], ['POST', `/${P1}/members/accept`, { token: 'x', userId: 'ann' }], ['PATCH', `/${P1}/members/${GHOST}`, { role: 'viewer', userId: 'owner' }], ['DELETE', `/${P1}/members/${GHOST}`, { userId: 'owner' }]]) {
        assert.equal((await call(m, p, null, b)).status, 401, `${m} ${p} no token`);
        assert.equal((await call(m, p, 'nobody', b)).status, 401, `${m} ${p} bad token`);
    }
    lookupState = 'unavailable';
    assert.equal((await call('GET', `/${P1}/members`, 'owner')).status, 503);
    assert.equal(db.members.length, 0); assert.equal(db.events.length, 0);
});

// ---------- invitations ----------
test('owner invites: 201, the link goes to the mailer only (never in the response), the row holds a hash not the token, the audit row holds no address', async () => {
    const r = await invite('owner', P1, ' Ann@Example.COM ', 'viewer');
    assert.equal(r.status, 201);
    assert.deepEqual([r.json.invitation.email, r.json.invitation.role, r.json.invitation.status, r.json.emailSent], ['ann@example.com', 'viewer', 'pending', true]);
    assert.equal(mails.length, 1); assert.equal(mails[0].to, 'ann@example.com'); assert.equal(mails[0].projectTitle, 'Bakery');
    const token = tokenFromMail();
    assert.match(mails[0].link, /^https:\/\/vibebuild\.cc\/invite#v1\./);
    assert.ok(!r.text.includes(token) && !r.text.includes('token') && !r.text.includes('v1.'));
    const row = db.members[0];
    assert.deepEqual([row.project_id, row.user_id, row.invited_by, row.status, row.role], [P1, null, 'owner', 'pending', 'viewer']);
    assert.ok(row.token_hash && !token.includes(row.token_hash) && !JSON.stringify(row).includes(token));
    assert.equal(db.events.length, 1);
    assert.equal(db.events[0].event, 'invited');
    assert.ok(!JSON.stringify(db.events[0]).includes('ann@') && !JSON.stringify(db.events[0]).includes(token));
});

test('invitation input is validated: role "owner" and any unknown role, bad addresses, self-invite', async () => {
    for (const role of ['owner', 'admin', '', undefined, null, 5, ['editor'], { a: 1 }]) assert.equal((await call('POST', `/${P1}/members/invitations`, 'owner', { email: 'ann@example.com', role })).status, 400, String(role));
    for (const email of ['', 'nope', 'a@b', 'a@@b.com', 'a b@example.com', 'x'.repeat(300) + '@example.com', undefined, 5, ['a@example.com'], 'ann@example.com\r\nBcc: evil@example.com']) assert.equal((await call('POST', `/${P1}/members/invitations`, 'owner', { email, role: 'editor' })).status, 400, String(email).slice(0, 30));
    assert.equal((await invite('owner', P1, 'OWNER@example.com')).status, 400); // cannot invite yourself
    assert.equal(db.members.length, 0); assert.deepEqual(mails, []);
});

test('mass assignment: status, user id, inviter and project id in the body are ignored', async () => {
    const r = await invite('owner', P1, 'ann@example.com', 'viewer', { status: 'active', user_id: 'mallory', invited_by: 'mallory', project_id: P2, token_hash: 'x', id: GHOST, expires_at: '2099-01-01', role_override: 'editor' });
    assert.equal(r.status, 201);
    const row = db.members[0];
    assert.deepEqual([row.status, row.user_id, row.invited_by, row.project_id, row.role], ['pending', null, 'owner', P1, 'viewer']);
    assert.notEqual(row.id, GHOST); assert.notEqual(row.token_hash, 'x');
    assert.ok(new Date(row.expires_at).getTime() < Date.now() + 8 * 86400_000);
});

test('with no usable COLLAB_INVITE_KEY nothing is created (503) and no mail is sent', async () => {
    for (const k of [undefined, '', 'short', 'k'.repeat(31)]) { env.COLLAB_INVITE_KEY = k; assert.equal((await invite('owner', P1, 'ann@example.com')).status, 503); }
    assert.equal(db.members.length, 0); assert.deepEqual(mails, []);
});

test('only the owner of THAT project can invite: a stranger gets 404 (same as a missing project), an editor and a viewer get 403, another project\'s owner gets 404', async () => {
    await member('ann', 'editor'); await member('bob', 'viewer');
    const before = db.members.length;
    assert.equal((await invite('mallory', P1, 'cat@example.com')).status, 404);
    assert.equal((await invite('owner2', P1, 'cat@example.com')).status, 404); // owner of ANOTHER project
    assert.equal((await invite('ann', P1, 'cat@example.com')).status, 403);
    assert.equal((await invite('bob', P1, 'cat@example.com')).status, 403);
    assert.equal((await invite('owner', GHOST, 'cat@example.com')).status, 404);
    assert.equal((await invite('owner', 'not-a-uuid', 'cat@example.com')).status, 404);
    assert.equal(db.members.length, before);
});

test('duplicates: the same address twice is 409, an existing member\'s address is 409', async () => {
    assert.equal((await invite('owner', P1, 'ann@example.com')).status, 201);
    const dup = await invite('owner', P1, 'ANN@example.com'); assert.deepEqual([dup.status, dup.json.error], [409, 'already_invited']);
    await accept('ann', P1, tokenFromMail());
    const dup2 = await invite('owner', P1, 'ann@example.com'); assert.deepEqual([dup2.status, dup2.json.error], [409, 'already_member']);
    assert.equal(db.members.length, 1);
});

test('seat limit counts accepted and pending, and is data (PROJECT_COLLAB_LIMITS)', async () => {
    env.PROJECT_COLLAB_LIMITS = JSON.stringify({ maxActiveMembers: 2 });
    assert.equal((await invite('owner', P1, 'a1@example.com')).status, 201);
    assert.equal((await invite('owner', P1, 'a2@example.com')).status, 201);
    const r = await invite('owner', P1, 'a3@example.com'); assert.deepEqual([r.status, r.json.error, r.json.limit], [409, 'seat_limit', 2]);
    // another project is not affected by this one's seats
    assert.equal((await invite('owner2', P2, 'a3@example.com')).status, 201);
});

test('spam caps: pending per project, per owner per day, per address per day across projects; a revoke does not give the allowance back', async () => {
    env.PROJECT_COLLAB_LIMITS = JSON.stringify({ maxActiveMembers: 50, maxPendingInvites: 2, invitesPerOwnerPerDay: 4, invitesPerEmailPerDay: 2 });
    assert.equal((await invite('owner', P1, 'a1@example.com')).status, 201);
    assert.equal((await invite('owner', P1, 'a2@example.com')).status, 201);
    assert.equal((await invite('owner', P1, 'a3@example.com')).status, 429); // pending cap
    const rev = db.members.find((m) => m.invited_email === 'a1@example.com');
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${rev.id}`, 'owner')).status, 200);
    assert.equal((await invite('owner', P1, 'a1@example.com')).status, 201); // 3rd of the owner's 4 today, 2nd to a1
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${db.members.find((m) => m.status === 'pending' && m.invited_email === 'a1@example.com').id}`, 'owner')).status, 200);
    assert.equal((await invite('owner', P1, 'a1@example.com')).status, 429); // a1 has had 2 today already
    assert.equal((await invite('owner', P1, 'a9@example.com')).status, 201); // 4th for the owner
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${db.members.find((m) => m.status === 'pending' && m.invited_email === 'a9@example.com').id}`, 'owner')).status, 200);
    assert.equal((await invite('owner', P1, 'b1@example.com')).status, 429); // owner cap of 4 reached
    // a different owner inviting the same address is capped by the address, not the owner
    assert.equal((await invite('owner2', P2, 'a2@example.com')).status, 201); // 2nd to a2
    assert.equal((await invite('owner2', P2, 'a2@example.com')).status, 429); // a2 has had 2 today
    assert.equal(mails.length, 5);
});

test('a mailer that throws, or sends nothing, does not lose the invitation or leak the link', async () => {
    const app = express(); app.use(express.json());
    app.use('/api/projects', createCollaborationRouter({ supabase: db.client, lookup, env, log: () => {}, sendInvitation: async () => { throw new Error('smtp down'); } }));
    const s = await listen(app);
    const r = await fetch(`${s.base}/api/projects/${P1}/members/invitations`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner' }, body: JSON.stringify({ email: 'ann@example.com', role: 'editor' }) });
    const j = await r.json(); await s.close();
    assert.deepEqual([r.status, j.emailSent], [201, false]); assert.equal(db.members.length, 1);
});

// ---------- accept ----------
test('accept: the invited, verified account becomes an active member with the role on the row; the token works once', async () => {
    await invite('owner', P1, 'ann@example.com', 'viewer'); const token = tokenFromMail();
    const a = await accept('ann', P1, token);
    assert.deepEqual([a.status, a.json.role, a.json.projectId], [200, 'viewer', P1]);
    const row = db.members[0];
    assert.deepEqual([row.status, row.user_id, row.token_hash], ['active', 'ann', null]);
    assert.ok(row.accepted_at);
    assert.deepEqual(db.events.map((e) => e.event), ['invited', 'accepted']);
    assert.equal((await accept('ann', P1, token)).status, 404); // single use
    assert.equal((await accept('mallory', P1, token)).status, 404);
});

test('accept: a leaked link is useless to anyone but the invited address', async () => {
    await invite('owner', P1, 'ann@example.com'); const token = tokenFromMail();
    const r = await accept('mallory', P1, token);
    assert.deepEqual([r.status, r.json.error], [403, 'wrong_account']);
    assert.equal(db.members[0].status, 'pending'); assert.equal(db.members[0].user_id, null);
    // the invitee can still use it afterwards: a stranger's failed try does not burn it
    assert.equal((await accept('ann', P1, token)).status, 200);
});

test('accept: an account whose email is unverified or missing is refused even when the address matches', async () => {
    await invite('owner', P1, 'ann@example.com'); const token = tokenFromMail();
    assert.equal((await accept('unverified', P1, token)).status, 403);
    assert.equal((await accept('noemail', P1, token)).status, 403);
    assert.equal(db.members[0].status, 'pending');
});

test('accept: the address match ignores case', async () => {
    ACCOUNTS.ann.email = 'Ann@Example.com';
    try { await invite('owner', P1, 'ann@example.com'); assert.equal((await accept('ann', P1, tokenFromMail())).status, 200); } finally { ACCOUNTS.ann.email = 'ann@example.com'; }
});

test('accept: a token for project 1 does not work at project 2\'s URL, and a forged, truncated, swapped or empty token is the same generic 404', async () => {
    await invite('owner', P1, 'ann@example.com'); const token = tokenFromMail(); const [v, id, proj, exp, nonce, sig] = token.split('.');
    const bodies = [token, `${token}x`, token.slice(0, -2), '', undefined, null, 5, { a: 1 }, [token], [v, id, proj, exp, 'b'.repeat(32), sig].join('.'), [v, id, P2, exp, nonce, sig].join('.'), [v, GHOST, proj, exp, nonce, sig].join('.'), [v, id, proj, String(Number(exp) + 99999), nonce, sig].join('.')];
    for (const t of bodies.slice(1)) { const r = await accept('ann', P1, t); assert.deepEqual([r.status, r.json.error], [404, 'invalid_invitation'], String(t).slice(0, 20)); }
    const wrongProject = await accept('ann', P2, token); assert.deepEqual([wrongProject.status, wrongProject.json.error], [404, 'invalid_invitation']);
    assert.equal(db.members[0].status, 'pending');
    assert.equal((await accept('ann', P1, token)).status, 200);
});

test('accept: a token signed with a different key (an attacker\'s own) is refused, and so is one that matches a row whose hash differs (a replaced invitation)', async () => {
    await invite('owner', P1, 'ann@example.com'); const row = db.members[0];
    const evil = signInvite({ inviteId: row.id, projectId: P1, expiresAt: new Date(Date.now() + 3600_000), key: 'x'.repeat(40) });
    assert.equal((await accept('ann', P1, evil.token)).status, 404);
    const right = signInvite({ inviteId: row.id, projectId: P1, expiresAt: new Date(Date.now() + 3600_000), key: KEY }); // validly signed, but not the nonce on the row
    assert.equal((await accept('ann', P1, right.token)).status, 404);
    assert.equal(row.status, 'pending');
});

test('accept: expired and revoked invitations are refused', async () => {
    await invite('owner', P1, 'ann@example.com'); const token = tokenFromMail();
    clock += 8 * 86400_000;
    assert.equal((await accept('ann', P1, token)).status, 404);
    clock = Date.now();
    await invite('owner', P1, 'bob@example.com'); const t2 = tokenFromMail();
    const id = db.members.find((m) => m.invited_email === 'bob@example.com').id;
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${id}`, 'owner')).status, 200);
    assert.equal((await accept('bob', P1, t2)).status, 404);
    assert.deepEqual(db.members.find((m) => m.id === id).token_hash, null);
});

test('accept: the owner cannot accept an invitation to their own project, and nobody takes a seat beyond the limit', async () => {
    ACCOUNTS.owner.email = 'ann@example.com';
    try { await invite('owner', P1, 'cat@example.com'); db.members[0].invited_email = 'ann@example.com'; assert.deepEqual((await accept('owner', P1, tokenFromMail())).json.error, 'already_owner'); } finally { ACCOUNTS.owner.email = 'owner@example.com'; }
    env.PROJECT_COLLAB_LIMITS = JSON.stringify({ maxActiveMembers: 1 });
    db.members.length = 0; db.events.length = 0;
    await invite('owner', P1, 'bob@example.com'); const tb = tokenFromMail();
    env.PROJECT_COLLAB_LIMITS = JSON.stringify({ maxActiveMembers: 2 }); await invite('owner', P1, 'cat@example.com'); const tc = tokenFromMail();
    env.PROJECT_COLLAB_LIMITS = JSON.stringify({ maxActiveMembers: 1 });
    assert.equal((await accept('bob', P1, tb)).status, 200);
    const r = await accept('cat', P1, tc); assert.deepEqual([r.status, r.json.error], [409, 'seat_limit']);
});

test('accept: two simultaneous accepts of one invitation produce exactly one active member', async () => {
    await invite('owner', P1, 'ann@example.com'); const token = tokenFromMail();
    const rs = await Promise.all([accept('ann', P1, token), accept('ann', P1, token), accept('ann', P1, token)]);
    assert.equal(rs.filter((r) => r.status === 200).length, 1);
    assert.equal(db.members.filter((m) => m.status === 'active').length, 1);
});

// ---------- revoke, list ----------
test('revoke: IDOR across projects. An invitation id from another project, used through your own project, matches nothing and nothing is revoked', async () => {
    await invite('owner2', P2, 'ann@example.com'); const theirs = db.members[0].id;
    const r = await call('DELETE', `/${P1}/members/invitations/${theirs}`, 'owner');
    assert.equal(r.status, 404); assert.equal(db.members[0].status, 'pending');
    // and through the other project's URL it is refused for the wrong owner
    assert.equal((await call('DELETE', `/${P2}/members/invitations/${theirs}`, 'owner')).status, 404);
    assert.equal(db.members[0].status, 'pending');
    assert.equal((await call('DELETE', `/${P2}/members/invitations/${theirs}`, 'owner2')).status, 200);
});

test('revoke: members cannot revoke, an accepted seat is not an invitation, and a revoked row is kept', async () => {
    await member('ann'); await invite('owner', P1, 'bob@example.com'); const pending = db.members.find((m) => m.invited_email === 'bob@example.com');
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${pending.id}`, 'ann')).status, 403);
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${db.members[0].id}`, 'owner')).status, 404); // ann's accepted seat
    assert.equal(db.members[0].status, 'active');
    assert.equal((await call('DELETE', `/${P1}/members/invitations/${pending.id}`, 'owner')).status, 200);
    assert.equal(db.members.find((m) => m.id === pending.id).status, 'revoked');
});

test('list: the owner sees members and pending invitations, with no token, hash or other project\'s rows; a member is 403, a stranger 404', async () => {
    await member('ann'); await invite('owner', P1, 'bob@example.com'); await invite('owner2', P2, 'cat@example.com');
    const r = await call('GET', `/${P1}/members`, 'owner');
    assert.equal(r.status, 200); assert.equal(r.json.members.length, 2);
    assert.ok(!r.text.includes('token') && !r.text.includes('hash') && !r.text.includes('cat@example.com') && !r.text.includes('v1.'));
    assert.equal((await call('GET', `/${P1}/members`, 'ann')).status, 403);
    assert.equal((await call('GET', `/${P1}/members`, 'mallory')).status, 404);
});

test('me: members see their own role, strangers get 404, the owner is "owner"', async () => {
    await member('ann', 'viewer');
    assert.deepEqual((await call('GET', `/${P1}/members/me`, 'ann')).json.role, 'viewer');
    assert.deepEqual((await call('GET', `/${P1}/members/me`, 'owner')).json.role, 'owner');
    assert.equal((await call('GET', `/${P1}/members/me`, 'mallory')).status, 404);
    assert.equal((await call('GET', `/${P2}/members/me`, 'ann')).status, 404); // a member of P1 is nothing in P2
});

test('shared-with-me lists only the caller\'s active memberships', async () => {
    await member('ann', 'editor'); await member('ann', 'viewer', P2); await member('bob', 'viewer');
    await invite('owner', P1, 'cat@example.com');
    const r = await call('GET', '/shared-with-me', 'ann');
    assert.deepEqual(r.json.projects.map((p) => [p.id, p.role]).sort(), [[P1, 'editor'], [P2, 'viewer']]);
    assert.ok(!r.text.includes('bob'));
    assert.deepEqual((await call('GET', '/shared-with-me', 'cat')).json.projects, []);
    assert.deepEqual((await call('GET', '/shared-with-me', 'owner')).json.projects, []); // owning is not "shared with me"
});

// ---------- role escalation and removal ----------
test('escalation: no member can change a role, invite, list or remove anyone else, including themself to a higher role', async () => {
    const ed = await member('ann', 'editor'); const vw = await member('bob', 'viewer');
    const snapshot = JSON.stringify(db.members);
    assert.equal((await call('PATCH', `/${P1}/members/${ed.id}`, 'ann', { role: 'owner' })).status, 403);
    assert.equal((await call('PATCH', `/${P1}/members/${vw.id}`, 'bob', { role: 'editor' })).status, 403); // viewer promoting self
    assert.equal((await call('PATCH', `/${P1}/members/${vw.id}`, 'ann', { role: 'editor' })).status, 403); // editor promoting a viewer
    assert.equal((await call('DELETE', `/${P1}/members/${vw.id}`, 'ann')).status, 403); // editor removing a viewer
    assert.equal((await call('DELETE', `/${P1}/members/${ed.id}`, 'bob')).status, 403); // viewer removing an editor
    assert.equal((await invite('ann', P1, 'cat@example.com')).status, 403);
    assert.equal((await call('PATCH', `/${P1}/members/${ed.id}`, 'mallory', { role: 'editor' })).status, 404);
    assert.equal((await call('DELETE', `/${P1}/members/${ed.id}`, 'mallory')).status, 404);
    assert.equal(JSON.stringify(db.members), snapshot);
});

test('role change: owner only, editor or viewer only (never owner), scoped to the project, the extra body fields are ignored', async () => {
    const vw = await member('bob', 'viewer');
    for (const role of ['owner', 'admin', '', undefined, null, ['editor']]) assert.equal((await call('PATCH', `/${P1}/members/${vw.id}`, 'owner', { role })).status, 400, String(role));
    const r = await call('PATCH', `/${P1}/members/${vw.id}`, 'owner', { role: 'editor', user_id: 'mallory', status: 'pending', project_id: P2 });
    assert.equal(r.status, 200);
    assert.deepEqual([vw.role, vw.user_id, vw.status, vw.project_id], ['editor', 'bob', 'active', P1]);
    assert.equal((await call('PATCH', `/${P2}/members/${vw.id}`, 'owner2', { role: 'viewer' })).status, 404); // P2's owner, P1's member row
    assert.equal((await call('PATCH', `/${P1}/members/${vw.id}`, 'owner2', { role: 'viewer' })).status, 404);
    assert.equal(vw.role, 'editor');
    assert.equal(db.events.at(-1).event, 'role_changed');
});

test('removal: the owner removes a member and the seat stops working; a member can leave; nobody can remove the owner (the owner has no row)', async () => {
    const ed = await member('ann', 'editor'); const vw = await member('bob', 'viewer');
    assert.equal((await call('DELETE', `/${P1}/members/${ed.id}`, 'owner')).status, 200);
    assert.equal(ed.status, 'removed');
    assert.equal((await call('GET', `/${P1}/members/me`, 'ann')).status, 404);
    assert.equal((await call('DELETE', `/${P1}/members/${vw.id}`, 'bob')).status, 200); // leaves
    assert.deepEqual(db.events.slice(-2).map((e) => e.event), ['removed', 'left']);
    assert.equal((await call('DELETE', `/${P1}/members/${ed.id}`, 'owner')).status, 404); // already gone
    // the owner can be targeted by neither a row id nor their user id
    for (const target of ['owner', GHOST, 'null']) for (const who of ['owner', 'ann', 'mallory']) assert.ok([403, 404].includes((await call('DELETE', `/${P1}/members/${target}`, who)).status));
    assert.equal(db.projects.find((p) => p.id === P1).creator_id, 'owner');
});

test('ownership never moves and no row ever carries the owner role, whatever the calls', async () => {
    await member('ann'); await member('bob', 'viewer');
    const rows = [...db.members];
    for (const r of rows) await call('PATCH', `/${P1}/members/${r.id}`, 'owner', { role: 'owner' });
    await invite('owner', P1, 'cat@example.com', 'owner');
    assert.ok(db.members.every((m) => ['editor', 'viewer'].includes(m.role)));
    assert.deepEqual(db.projects.map((p) => p.creator_id), ['owner', 'owner2']);
});

test('a removed member can be invited again (a new row) and a database outage answers 503 without changing state', async () => {
    const ed = await member('ann'); await call('DELETE', `/${P1}/members/${ed.id}`, 'owner');
    assert.equal((await invite('owner', P1, 'ann@example.com')).status, 201);
    const n = db.members.length;
    db.failTable.add('vibebuild_project_members');
    for (const [m, p, b] of [['GET', `/${P1}/members`], ['POST', `/${P1}/members/invitations`, { email: 'x@example.com', role: 'editor' }], ['GET', '/shared-with-me']]) assert.equal((await call(m, p, 'owner', b)).status, 503, `${m} ${p}`);
    db.failTable.delete('vibebuild_project_members');
    assert.equal(db.members.length, n);
});
