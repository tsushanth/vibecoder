import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollabDb } from '../helpers/collabFakeDb.mjs';
import { ROLE_ACTIONS, INVITE_ROLES, collabEnabled, collabLimits, DEFAULT_LIMITS, HARD_MAX, signInvite, verifyInvite, inviteKey, nonceHash, inviteUrl, canActOn, collabAllows } from '../../lib/collab.js';

const KEY = 'k'.repeat(40);
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const ON = { PROJECT_COLLAB: 'on' };
const P = (id, creator = 'owner') => ({ id, creator_id: creator });
const seat = (db, o) => db.members.push({ id: `m${db.members.length}`, project_id: P1, user_id: 'u1', invited_email: 'u1@example.com', role: 'editor', status: 'active', invited_by: 'owner', ...o });

test('the flag is strict: only the exact value "on" turns it on', () => {
    assert.equal(collabEnabled({ PROJECT_COLLAB: 'on' }), true);
    for (const v of [undefined, '', 'ON', 'true', '1', ' on', 'on ', 'off', 'yes']) assert.equal(collabEnabled({ PROJECT_COLLAB: v }), false, String(v));
});

test('the permission table: owner may do everything listed, editor never changes what is public or the owner-only settings, viewer only reads and forks', () => {
    for (const [action, roles] of Object.entries(ROLE_ACTIONS)) assert.ok(roles.includes('owner'), `owner lacks ${action}`);
    for (const a of ['visibility', 'publish', 'unpublish', 'delete', 'export_source', 'domains', 'secrets', 'members_manage']) assert.deepEqual(ROLE_ACTIONS[a], ['owner'], a);
    for (const a of ['tweak', 'retry', 'revert', 'rename', 'export_apk']) assert.deepEqual(ROLE_ACTIONS[a], ['owner', 'editor'], a);
    assert.deepEqual(Object.entries(ROLE_ACTIONS).filter(([, r]) => r.includes('viewer')).map(([a]) => a).sort(), ['fork', 'read_private']);
    assert.deepEqual([...INVITE_ROLES], ['editor', 'viewer']); // never invitable as owner
    assert.ok(Object.isFrozen(ROLE_ACTIONS));
});

test('limits are data: defaults, valid overrides, clamped to the hard maximum, junk ignored', () => {
    assert.deepEqual(collabLimits({}), { ...DEFAULT_LIMITS });
    assert.equal(collabLimits({ PROJECT_COLLAB_LIMITS: '{"maxActiveMembers":15}' }).maxActiveMembers, 15);
    assert.equal(collabLimits({ PROJECT_COLLAB_LIMITS: '{"maxActiveMembers":99999}' }).maxActiveMembers, HARD_MAX.maxActiveMembers);
    assert.equal(collabLimits({ PROJECT_COLLAB_LIMITS: '{"maxActiveMembers":0}' }).maxActiveMembers, 0); // 0 seats = feature closed for everyone
    assert.equal(collabLimits({ PROJECT_COLLAB_LIMITS: '{"inviteTtlDays":0}' }).inviteTtlDays, DEFAULT_LIMITS.inviteTtlDays);
    for (const bad of ['not json', '[]', '{"maxActiveMembers":"9"}', '{"maxActiveMembers":-1}', '{"maxActiveMembers":1.5}', 'null']) assert.deepEqual(collabLimits({ PROJECT_COLLAB_LIMITS: bad }), { ...DEFAULT_LIMITS }, bad);
});

test('invitation token: round trip, and the stored hash is of the nonce only', () => {
    const exp = new Date(Date.now() + 3600_000);
    const s = signInvite({ inviteId: P2, projectId: P1, expiresAt: exp, key: KEY, nonce: 'a'.repeat(32) });
    const v = verifyInvite(s.token, { key: KEY });
    assert.deepEqual(v, { inviteId: P2, projectId: P1, nonceHash: nonceHash('a'.repeat(32)) });
    assert.equal(s.nonceHash, v.nonceHash);
    assert.ok(!s.token.includes(s.nonceHash));
});

test('invitation token: every field is covered by the signature, and a wrong key, expiry or format is refused', () => {
    const exp = new Date(Date.now() + 3600_000);
    const s = signInvite({ inviteId: P2, projectId: P1, expiresAt: exp, key: KEY });
    const [v, id, proj, e, nonce, sig] = s.token.split('.');
    const swap = (i, val) => { const a = [v, id, proj, e, nonce, sig]; a[i] = val; return a.join('.'); };
    for (const forged of [swap(1, P1), swap(2, P2), swap(3, String(Number(e) + 86400)), swap(4, 'b'.repeat(32)), swap(5, 'c'.repeat(64)), swap(0, 'v2')]) assert.equal(verifyInvite(forged, { key: KEY }), null);
    assert.equal(verifyInvite(s.token, { key: 'z'.repeat(40) }), null);
    assert.equal(verifyInvite(s.token, { key: KEY, nowMs: Date.now() + 2 * 3600_000 }), null); // expired
    for (const junk of [undefined, null, 42, {}, '', 'v1', `${s.token}x`, `${s.token}.extra`, s.token.toUpperCase(), 'a'.repeat(500), `${s.token}\n`]) assert.equal(verifyInvite(junk, { key: KEY }), null, String(junk).slice(0, 20));
});

test('invitation token: no usable key means nothing is signed or accepted (no fallback key)', () => {
    const exp = new Date(Date.now() + 3600_000);
    assert.equal(signInvite({ inviteId: P2, projectId: P1, expiresAt: exp, key: null }), null);
    assert.equal(signInvite({ inviteId: P2, projectId: P1, expiresAt: exp, key: 'short' }), null);
    assert.equal(inviteKey({ COLLAB_INVITE_KEY: 'short' }), null);
    assert.equal(inviteKey({ WORKER_SECRET: KEY, INTERNAL_AUTH_KEY: KEY }), null); // other services' keys are never reused
    assert.equal(inviteKey({ COLLAB_INVITE_KEY: KEY }), KEY);
    const s = signInvite({ inviteId: P2, projectId: P1, expiresAt: exp, key: KEY });
    assert.equal(verifyInvite(s.token, { key: null }), null);
});

test('the invitation link carries the token in the fragment, never the path or query', () => {
    const u = inviteUrl('v1.abc', 'https://vibebuild.cc/');
    assert.equal(u, 'https://vibebuild.cc/invite#v1.abc');
    assert.ok(!u.includes('?'));
});

test('canActOn: flag off is exactly the old rule: the creator, and nobody else, with no database call', async () => {
    const db = createCollabDb(); seat(db, {});
    assert.equal((await canActOn(P(P1), { id: 'owner', verified: true }, 'tweak', { client: db.client, env: {} })).allowed, true);
    const r = await canActOn(P(P1), { id: 'u1', verified: true }, 'tweak', { client: db.client, env: {} });
    assert.deepEqual([r.allowed, r.reason], [false, 'collab_off']);
    assert.deepEqual(db.queries, []);
});

test('canActOn: the creator is the owner and is allowed every listed action, verified or not (the route already proved the id)', async () => {
    const db = createCollabDb();
    for (const a of Object.keys(ROLE_ACTIONS)) for (const env of [{}, ON]) assert.equal((await canActOn(P(P1), { id: 'owner', verified: false }, a, { client: db.client, env })).allowed, true, a);
    assert.deepEqual(db.queries, []);
});

test('canActOn: editor and viewer get exactly their role\'s actions', async () => {
    const db = createCollabDb(); seat(db, { user_id: 'ed', role: 'editor', invited_email: 'ed@example.com' }); seat(db, { user_id: 'vw', role: 'viewer', invited_email: 'vw@example.com' });
    for (const [who, role] of [['ed', 'editor'], ['vw', 'viewer']]) {
        for (const [action, roles] of Object.entries(ROLE_ACTIONS)) {
            const r = await canActOn(P(P1), { id: who, verified: true }, action, { client: db.client, env: ON });
            assert.equal(r.allowed, roles.includes(role), `${who} ${action}`);
            assert.equal(r.role, role);
        }
    }
});

test('canActOn: unknown or inherited action names are denied, even for the owner', async () => {
    for (const a of ['', 'TWEAK', 'toString', '__proto__', 'constructor', 'hasOwnProperty', undefined, null, 5]) assert.equal((await canActOn(P(P1), { id: 'owner', verified: true }, a, { env: ON })).allowed, false, String(a));
});

test('canActOn: an unverified caller never gets a member\'s rights (anonymous device ids cannot collaborate)', async () => {
    const db = createCollabDb(); seat(db, {});
    const r = await canActOn(P(P1), { id: 'u1', verified: false }, 'tweak', { client: db.client, env: ON });
    assert.deepEqual([r.allowed, r.reason], [false, 'unverified']);
    assert.deepEqual(db.queries, []);
});

test('canActOn: a membership in project 1 grants nothing in project 2 (cross-project isolation)', async () => {
    const db = createCollabDb(); seat(db, { role: 'editor' });
    assert.equal((await canActOn(P(P1), { id: 'u1', verified: true }, 'tweak', { client: db.client, env: ON })).allowed, true);
    const r = await canActOn(P(P2), { id: 'u1', verified: true }, 'tweak', { client: db.client, env: ON });
    assert.deepEqual([r.allowed, r.reason], [false, 'not_member']);
});

test('canActOn: pending, revoked and removed rows grant nothing, and neither does another user\'s row', async () => {
    for (const status of ['pending', 'revoked', 'removed']) {
        const db = createCollabDb(); seat(db, { status, user_id: status === 'pending' ? null : 'u1', token_hash: 'h', expires_at: 'x' });
        assert.equal((await canActOn(P(P1), { id: 'u1', verified: true }, 'tweak', { client: db.client, env: ON })).allowed, false, status);
    }
    const db = createCollabDb(); seat(db, { user_id: 'someone-else' });
    assert.equal((await canActOn(P(P1), { id: 'u1', verified: true }, 'tweak', { client: db.client, env: ON })).allowed, false);
});

test('canActOn: a stray row with role "owner" (or any unknown role) grants nothing', async () => {
    for (const role of ['owner', 'admin', '', null]) {
        const db = createCollabDb(); seat(db, { role });
        for (const a of ['tweak', 'delete', 'read_private']) assert.equal((await canActOn(P(P1), { id: 'u1', verified: true }, a, { client: db.client, env: ON })).allowed, false, `${role} ${a}`);
    }
});

test('canActOn: a database error denies (fails closed)', async () => {
    const db = createCollabDb(); seat(db, {}); db.failTable.add('vibebuild_project_members');
    const r = await canActOn(P(P1), { id: 'u1', verified: true }, 'tweak', { client: db.client, env: ON });
    assert.deepEqual([r.allowed, r.reason], [false, 'lookup_failed']);
});

test('canActOn: bad input is denied without a lookup', async () => {
    const db = createCollabDb();
    for (const [p, u] of [[null, { id: 'u', verified: true }], [{ creator_id: 'x' }, { id: 'u', verified: true }], [P(P1), null], [P(P1), { id: '', verified: true }], [P(P1), { id: 7, verified: true }]]) assert.equal((await canActOn(p, u, 'tweak', { client: db.client, env: ON })).allowed, false);
    assert.deepEqual(db.queries, []);
});

test('collabAllows with the flag off returns the plain value false at once and touches nothing', () => {
    let calls = 0; const verifyUser = async () => { calls++; return 'u1'; };
    const out = collabAllows({}, P(P1), 'u1', 'tweak', { env: {}, verifyUser, client: { from() { calls++; throw new Error('no'); } } });
    assert.equal(out, false); // not a promise
    assert.equal(calls, 0);
});

test('collabAllows with the flag on: an editor with their own token is allowed and the action is audited first', async () => {
    const db = createCollabDb(); seat(db, {});
    assert.equal(await collabAllows({}, P(P1), 'u1', 'tweak', { env: ON, client: db.client, verifyUser: async () => 'u1' }), true);
    assert.equal(db.events.length, 1);
    assert.deepEqual([db.events[0].project_id, db.events[0].actor_id, db.events[0].event, db.events[0].detail], [P1, 'u1', 'member_action', { action: 'tweak', role: 'editor' }]);
});

test('collabAllows with the flag on: refused with no token, with another user\'s token, and when the token lookup throws; nothing is audited', async () => {
    const db = createCollabDb(); seat(db, {});
    for (const verifyUser of [async () => null, async () => 'someone-else', async () => { throw new Error('down'); }]) assert.equal(await collabAllows({}, P(P1), 'u1', 'tweak', { env: ON, client: db.client, verifyUser }), false);
    assert.equal(db.events.length, 0);
});

test('collabAllows with the flag on: a viewer is refused a write and nothing is audited; a failed audit write refuses an editor\'s action', async () => {
    const db = createCollabDb(); seat(db, { user_id: 'vw', role: 'viewer', invited_email: 'v@example.com' }); seat(db, { user_id: 'ed', role: 'editor', invited_email: 'e@example.com' });
    assert.equal(await collabAllows({}, P(P1), 'vw', 'tweak', { env: ON, client: db.client, verifyUser: async () => 'vw' }), false);
    assert.equal(db.events.length, 0);
    db.failTable.add('vibebuild_project_member_events');
    assert.equal(await collabAllows({}, P(P1), 'ed', 'tweak', { env: ON, client: db.client, verifyUser: async () => 'ed' }), false);
});
