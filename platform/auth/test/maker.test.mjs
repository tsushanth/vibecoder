// The app maker's role (auth/maker.js): only a keyed hash of the maker's address is stored, the maker's own session carries maker: true,
// and the data rules (maker_write, the maker's in-app read of inbox tables) are enforced from that flag on the server. No database needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makerTag, isMakerTag, createMemoryMakerStore } from '../maker.js';
import { createAuthService } from '../service.js';
import { handleDb } from '../../data/routes.js';
import { buildQuery } from '../../data/query.js';
import { validateSpec, planMigration } from '../../data/schema.js';
import { createAdmin } from '../../proxy-app/admin.js';

const MASTER = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const ANN = '11111111-2222-3333-4444-555555555555';
const BOB = '66666666-7777-8888-9999-000000000000';

test('makerTag: keyed by app and platform key, case and space insensitive, never the address itself', () => {
    const a = makerTag(MASTER, 'shop-a', ' Ann@Example.com ');
    assert.equal(a.length, 32);
    assert.ok(a.equals(makerTag(MASTER, 'shop-a', 'ann@example.com')));
    assert.ok(!a.equals(makerTag(MASTER, 'shop-b', 'ann@example.com')), 'another app gets another tag');
    assert.ok(!a.equals(makerTag(OTHER, 'shop-a', 'ann@example.com')), 'another platform key gets another tag');
    assert.equal(a.toString('utf8').includes('ann'), false);
    assert.equal(makerTag(MASTER, 'shop-a', 'not an address'), null);
    assert.equal(isMakerTag(MASTER, 'shop-a', 'ann@example.com', a), true);
    assert.equal(isMakerTag(MASTER, 'shop-a', 'bob@example.com', a), false);
    assert.equal(isMakerTag(MASTER, 'shop-a', 'ann@example.com', null), false);
    assert.equal(isMakerTag(MASTER, 'shop-a', 'ann@example.com', Buffer.alloc(5)), false);
});

// a tiny in-memory auth store: enough for link sign-in and session checks
function memAuthStore() {
    const links = new Map(); const users = new Map(); const sessions = new Map();
    return {
        async addLink({ tokenHash, appId, email }) { links.set(tokenHash.toString('hex'), { appId, email }); },
        async consumeLink({ tokenHash, appId }) { const k = tokenHash.toString('hex'); const l = links.get(k); if (!l || l.appId !== appId) return null; links.delete(k); return l.email; },
        async upsertUser({ appId, email }) { const k = `${appId} ${email}`; if (!users.has(k)) users.set(k, email === 'ann@example.com' ? ANN : BOB); return users.get(k); },
        async createSession({ jti, appId, userId }) { sessions.set(jti, { appId, userId, email: [...users.entries()].find(([, v]) => v === userId)[0].split(' ')[1] }); },
        async activeSession({ jti, appId }) { const s = sessions.get(jti); return s && s.appId === appId ? { userId: s.userId, email: s.email } : null; },
    };
}
const limiterStore = { async incr() { return 1; }, async add() { return 0; } };

async function setup({ makerOn = true, makerFails = false } = {}) {
    const makers = createMemoryMakerStore();
    await makers.set('shop-a', makerTag(MASTER, 'shop-a', 'ann@example.com'));
    const sent = [];
    const svc = createAuthService({
        store: memAuthStore(), limiterStore, masterKey: MASTER, mailer: { async send(m) { sent.push(m); } },
        linkFor: async (appId, token) => `https://${appId}.vibebuild.cc/?vibe_login=${token}`,
        makerFor: makerOn ? async (appId) => { if (makerFails) throw new Error('db down'); return makers.get(appId); } : undefined,
    });
    const signIn = async (email, appId = 'shop-a') => {
        await svc.requestLink({ appId, email, ip: '1.1.1.1' });
        return svc.consumeLink({ appId, token: new URL(sent.at(-1).link).searchParams.get('vibe_login') });
    };
    return { svc, signIn, makers };
}

test('the maker signing in to their own app gets maker: true; anyone else, or the maker on another app, gets false', async () => {
    const { svc, signIn } = await setup();
    const ann = await signIn('Ann@example.com');
    assert.equal(ann.user.maker, true);
    assert.equal((await svc.verifySession({ appId: 'shop-a', token: ann.token })).user.maker, true);
    const bob = await signIn('bob@example.com');
    assert.equal(bob.user.maker, false);
    assert.equal((await svc.verifySession({ appId: 'shop-a', token: bob.token })).user.maker, false);
    assert.equal((await signIn('ann@example.com', 'shop-b')).user.maker, false, 'no maker registered for shop-b');
});

test('with the role off sessions carry no maker field at all; a lookup failure fails closed (maker: false, sign-in still works)', async () => {
    const off = await setup({ makerOn: false });
    const u = (await off.signIn('ann@example.com')).user;
    assert.equal('maker' in u, false);
    const broken = await setup({ makerFails: true });
    const r = await broken.signIn('ann@example.com');
    assert.equal(r.ok, true);
    assert.equal(r.user.maker, false);
});

const T = (tables) => ({ version: 1, tables });
const products = { access: 'maker_write', columns: { name: { type: 'text', required: true }, price: { type: 'number' } } };
const orders = { access: 'inbox', columns: { items: { type: 'text', required: true } } };
const spec = validateSpec(T({ products, orders }), { allowInbox: true, allowMakerWrite: true }).spec;
const q = (request, userId, maker) => buildQuery({ spec, schemaName: 'app_x', request, userId, maker });

test('maker_write: refused unless allowed; anyone reads; only the maker adds, changes or deletes', () => {
    assert.deepEqual(validateSpec(T({ products })).errors, [{ code: 'bad_access', table: 'products' }]);
    assert.equal(validateSpec(T({ products }), { allowGuest: true, allowInbox: true }).ok, false, 'other switches do not allow it');
    assert.equal(q({ op: 'select', table: 'products' }).ok, true, 'signed out reads');
    assert.doesNotMatch(q({ op: 'select', table: 'products' }, BOB).text, /user_id" =/, 'reads are not scoped');
    assert.deepEqual(q({ op: 'insert', table: 'products', rows: [{ name: 'x' }] }), { ok: false, status: 401, code: 'unauthenticated' });
    assert.deepEqual(q({ op: 'insert', table: 'products', rows: [{ name: 'x' }] }, BOB, false), { ok: false, status: 403, code: 'maker_only' });
    assert.deepEqual(q({ op: 'delete', table: 'products', where: [{ col: 'name', op: 'eq', val: 'x' }] }, BOB, false), { ok: false, status: 403, code: 'maker_only' });
    assert.deepEqual(q({ op: 'update', table: 'products', set: { price: 1 }, where: [{ col: 'name', op: 'eq', val: 'x' }] }, BOB, true).ok, true);
    assert.equal(q({ op: 'insert', table: 'products', rows: [{ name: 'x' }] }, ANN, true).ok, true);
    assert.deepEqual(q({ op: 'insert', table: 'products', rows: [{ name: 'x' }] }, null, true), { ok: false, status: 401, code: 'unauthenticated' }, 'maker without a user is nobody');
});

test('inbox: a visitor reads only their own rows; the maker reads, changes and deletes every row in the app', () => {
    assert.match(q({ op: 'select', table: 'orders' }, BOB, false).text, /"user_id" = \$/);
    assert.doesNotMatch(q({ op: 'select', table: 'orders' }, ANN, true).text, /"user_id" = /);
    assert.doesNotMatch(q({ op: 'delete', table: 'orders', where: [{ col: 'items', op: 'eq', val: 'x' }] }, ANN, true).text, /"user_id" = /);
    assert.deepEqual(q({ op: 'select', table: 'orders' }), { ok: false, status: 401, code: 'unauthenticated' });
});

test('migrations: owner -> maker_write needs the wider-access confirmation; maker_write -> public_read too (more people may write); public_read -> maker_write does not', () => {
    const cur = (access) => validateSpec(T({ products: { ...products, access } }), { allowMakerWrite: true }).spec;
    const kinds = (from, to) => planMigration(cur(from), cur(to)).destructive?.map((d) => d.kind) ?? [];
    assert.deepEqual(kinds('owner', 'maker_write'), ['widen_access']);
    assert.deepEqual(kinds('maker_write', 'public_read'), ['widen_access']);
    assert.deepEqual(kinds('public_read', 'maker_write'), []);
});

test('the db route takes the maker flag from the verified session only, never from the request', async () => {
    const executor = { currentSpec: async () => ({ spec }), ensure: async () => 'app_x', run: async (appId, built) => ({ ok: true, rows: [{ text: built.text }] }) };
    const auth = (maker) => ({ verifySession: async () => ({ ok: true, user: { id: BOB, email: 'b@x.y', maker } }) });
    const ins = { op: 'insert', table: 'products', rows: [{ name: 'x' }] };
    assert.equal((await handleDb({ body: ins, bearer: 't', appId: 'shop-a', auth: auth(false), executor })).status, 403);
    assert.equal((await handleDb({ body: { ...ins, maker: true }, bearer: 't', appId: 'shop-a', auth: auth(undefined), executor })).status, 400, 'an extra key is refused');
    assert.equal((await handleDb({ body: ins, bearer: 't', appId: 'shop-a', auth: auth(true), executor })).status, 200);
});

test('admin route POST /admin/apps/:app/maker stores only the tag; null removes it; 404 while the role is off', async () => {
    const makers = createMemoryMakerStore();
    const appStore = { async get(id) { return id === 'shop-a' ? { enabled: true, domains: [] } : null; } };
    const token = 'x'.repeat(40);
    const call = (admin, body, appId = 'shop-a') => admin({ method: 'POST', pathname: `/admin/apps/${appId}/maker`, query: new URLSearchParams(), headers: { authorization: `Bearer ${token}` }, ip: '1.1.1.1', readBody: async () => ({ value: body }) });
    const on = createAdmin({ token, appStore, makerStore: { get: makers.get, set: async (id, tag) => (id === 'shop-a' ? makers.set(id, tag) : false) }, masterKey: MASTER, limiterStore: { async incr() { return 1; }, async get() { return 0; } }, baseDomain: 'vibebuild.cc' });
    assert.equal((await call(on, { email: 'Ann@Example.com' })).status, 204);
    assert.ok((await makers.get('shop-a')).equals(makerTag(MASTER, 'shop-a', 'ann@example.com')));
    assert.equal((await call(on, { email: 'nope' })).status, 400);
    assert.equal((await call(on, { email: 5 })).status, 400);
    assert.equal((await call(on, { email: 'a@b.co' }, 'shop-z')).status, 404);
    assert.equal((await call(on, { email: null })).status, 204);
    assert.equal(await makers.get('shop-a'), null);
    const off = createAdmin({ token, appStore, limiterStore: { async incr() { return 1; }, async get() { return 0; } }, baseDomain: 'vibebuild.cc' });
    assert.equal((await call(off, { email: 'ann@example.com' })).status, 404);
});
