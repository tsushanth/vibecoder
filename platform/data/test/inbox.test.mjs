import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { createPgStores } from '../../store/pg.js';
import { createAuthStore } from '../../auth/pgStore.js';
import { createStorageStore } from '../../storage/pgStore.js';
import { createStorageService } from '../../storage/service.js';
import { createDataExecutor } from '../executor.js';
import { createDataAdmin } from '../adminData.js';
import { validateSpec, planMigration, looksSensitive } from '../schema.js';
import { buildQuery } from '../query.js';
import { createHandler } from '../../proxy-app/server.js';
import { createLimiter } from '../../vibe-proxy/limits.js';
import { createMeter } from '../../vibe-proxy/meter.js';
import { createResendMailer } from '../../auth/mailer.js';
import { INBOX_SIGNIN_NOTICE, hasInboxTable } from '../inboxNotice.js';

const T = (tables) => ({ version: 1, tables });
const inbox = { access: 'inbox', columns: { message: { type: 'text' } } };

test('inbox is refused unless the caller allows it, and then only without password, card or ID columns', () => {
    assert.deepEqual(validateSpec(T({ orders: inbox })).errors, [{ code: 'bad_access', table: 'orders' }]);
    assert.equal(validateSpec(T({ orders: inbox }), { allowInbox: true }).ok, true);
    for (const bad of ['password', 'user_password', 'pwd', 'card_number', 'credit_card', 'cvv', 'card_cvc', 'ssn', 'social_security_number', 'passport_no', 'national_id', 'tax_id', 'drivers_license', 'aadhaar', 'iban', 'security_code']) {
        const v = validateSpec(T({ orders: { access: 'inbox', columns: { [bad]: { type: 'text' } } } }), { allowInbox: true });
        assert.deepEqual(v.errors, [{ code: 'sensitive_column', table: 'orders', column: bad }], bad);
    }
    for (const ok of ['name', 'phone', 'address', 'notes', 'card_title', 'flashcard', 'id_photo_caption', 'order_id', 'message', 'quantity']) assert.equal(looksSensitive(ok), false, ok);
    // the same names are not checked on other tables (the worker's rules and the Terms cover them there)
    assert.equal(validateSpec(T({ x: { access: 'owner', columns: { password: { type: 'text' } } } })).ok, true);
});

test('an existing table is never switched to inbox, however much is confirmed; a new one is created; moves away from inbox follow the usual rules', () => {
    const cur = validateSpec(T({ orders: { access: 'owner', columns: { message: { type: 'text' } } }, old: { access: 'private', columns: { v: { type: 'text' } } } })).spec;
    for (const t of ['orders', 'old']) {
        const next = validateSpec(T({ ...cur.tables, [t]: { ...cur.tables[t], access: 'inbox' } }), { allowInbox: true }).spec;
        const plan = planMigration(cur, next, { allowDestructive: true, allowWiderAccess: true });
        assert.deepEqual([plan.ok, plan.errors], [false, [{ code: 'inbox_needs_new_table', table: t }]]);
    }
    const withNew = validateSpec(T({ ...cur.tables, inbox1: inbox }), { allowInbox: true }).spec;
    const created = planMigration(cur, withNew); assert.equal(created.ok, true); assert.match(created.statements[0], /create table "inbox1"/);
    const same = planMigration(withNew, withNew); assert.deepEqual([same.ok, same.statements], [true, []]);
    const wider = validateSpec(T({ ...withNew.tables, inbox1: { ...inbox, access: 'public_read' } }), { allowInbox: true }).spec;
    assert.equal(planMigration(withNew, wider).ok, false); assert.deepEqual(planMigration(withNew, wider).destructive, [{ kind: 'widen_access', table: 'inbox1' }]);
    const narrower = validateSpec(T({ ...withNew.tables, inbox1: { ...inbox, access: 'owner' } }), { allowInbox: true }).spec;
    assert.equal(planMigration(withNew, narrower).ok, true);
});

test('in the browser an inbox table behaves exactly like an owner table', () => {
    const spec = validateSpec(T({ a: inbox, b: { access: 'owner', columns: { message: { type: 'text' } } } }), { allowInbox: true }).spec;
    const U = '11111111-1111-4111-8111-111111111111';
    const strip = (r) => (r.ok ? { kind: r.kind, text: r.text.replace(/"b"/g, '"a"'), values: r.values } : r);
    for (const req of [{ op: 'select', table: 'X' }, { op: 'insert', table: 'X', rows: [{ message: 'hi' }] }, { op: 'update', table: 'X', where: [{ col: 'id', op: 'eq', val: U }], set: { message: 'x' } }, { op: 'delete', table: 'X', where: [{ col: 'id', op: 'eq', val: U }] }]) {
        for (const userId of [null, U]) {
            const a = strip(buildQuery({ spec, schemaName: 'apps_0123456789abcdef0123', request: { ...req, table: 'a' }, userId }));
            const b = strip(buildQuery({ spec, schemaName: 'apps_0123456789abcdef0123', request: { ...req, table: 'b' }, userId }));
            assert.deepEqual(a, b, `${req.op} ${userId ? 'signed in' : 'signed out'}`);
        }
    }
    assert.equal(buildQuery({ spec, schemaName: 'apps_0123456789abcdef0123', request: { op: 'select', table: 'a' }, userId: null }).status, 401);
    assert.match(buildQuery({ spec, schemaName: 'apps_0123456789abcdef0123', request: { op: 'select', table: 'a' }, userId: U }).text, /"user_id" = \$1/);
});

test('the sign-in email carries the fixed notice only when one is given', async () => {
    const sent = [];
    const mailer = createResendMailer({ apiKey: 'k'.repeat(20), from: 'a@b.co', fetchImpl: async (u, i) => { sent.push(JSON.parse(i.body)); return new Response('{}', { status: 200 }); } });
    await mailer.send({ to: 'x@y.co', appId: 'shop', link: 'https://shop.vibebuild.cc/?vibe_login=t' });
    await mailer.send({ to: 'x@y.co', appId: 'shop', link: 'https://shop.vibebuild.cc/?vibe_login=t', notice: INBOX_SIGNIN_NOTICE });
    await mailer.sendCode({ to: 'x@y.co', appId: 'shop', code: '123456', notice: INBOX_SIGNIN_NOTICE });
    await mailer.send({ to: 'x@y.co', appId: 'shop', link: 'l', notice: 'a\nBcc: evil@x.co' });
    assert.ok(!sent[0].text.includes('made this app'));
    assert.ok(sent[1].text.endsWith(`\n\n${INBOX_SIGNIN_NOTICE}`)); assert.ok(sent[2].text.endsWith(`\n\n${INBOX_SIGNIN_NOTICE}`));
    assert.ok(!sent[3].text.includes('evil'));
    assert.equal(hasInboxTable(validateSpec(T({ a: inbox }), { allowInbox: true }).spec), true); assert.equal(hasInboxTable({ tables: { a: { access: 'owner' } } }), false);
});

// ---- the dashboard side, on real Postgres with a non-superuser proxy login ----
const TOKEN = 'admin-token-' + 'x'.repeat(40);
const R2 = { host: 'acct.r2.cloudflarestorage.com', bucket: 'vibe-files', accessKeyId: 'AKIDTEST0000000000', secretAccessKey: 'SECRETTEST'.padEnd(40, 'x') };
const APP = 'inbox-app';
let db, skip, pool, ex, server, server2, port, port2, uA, uB, deletes;
before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    await db.admin.query("do $$ begin if not exists (select 1 from pg_roles where rolname='proxy_sim') then create role proxy_sim login in role vibe_proxy; end if; end $$");
    const stores = createPgStores({ pool: db.pool, masterKey: masterKey() }); await stores.upsertApp({ appId: APP, enabled: true });
    pool = db.connFor({ user: 'proxy_sim', max: 4 }); ex = createDataExecutor({ pool });
    const au = createAuthStore({ pool: db.pool }); uA = await au.upsertUser({ appId: APP, email: 'ann@example.com' }); uB = await au.upsertUser({ appId: APP, email: 'bob@example.com' });
    const spec = validateSpec(T({ orders: { access: 'inbox', columns: { item: { type: 'text' } } }, wall: { access: 'public_read', columns: { text: { type: 'text' } } }, notes: { access: 'owner', columns: { n: { type: 'text' } } } }), { allowInbox: true }).spec;
    assert.equal((await ex.applySchema({ appId: APP, spec })).ok, true);
    const ins = (text, values) => ex.run(APP, { text, values });
    await ins('insert into "orders" ("item", "user_id") values ($1, $2)', ['tea', uA]); await ins('insert into "orders" ("item", "user_id") values ($1, $2)', ['cake', uA]); await ins('insert into "orders" ("item", "user_id") values ($1, $2)', ['soup', uB]);
    await ins('insert into "wall" ("text", "user_id") values ($1, $2)', ['ann says hi', uA]); await ins('insert into "notes" ("n", "user_id") values ($1, $2)', ['ann private', uA]); await ins('insert into "notes" ("n", "user_id") values ($1, $2)', ['bob private', uB]);
    const sstore = createStorageStore({ pool: db.pool }); deletes = [];
    const svc = createStorageService({ store: sstore, r2: R2, fetchImpl: async (u, i) => { deletes.push(i.method); return new Response(null, { status: 204 }); } });
    await sstore.reserve({ id: crypto.randomUUID(), appId: APP, userId: uA, objectKey: `${APP}/${uA}/f-a.png`, name: 'a.png', contentType: 'image/png', bytes: 5, isPublic: false, maxAppBytes: 1e6, maxAppFiles: 10 });
    const people = {
        async emailsFor(appId, ids) { return new Map((await db.pool.query('select id, email from platform.end_users where app_id = $1 and id = any($2::uuid[])', [appId, ids])).rows.map((r) => [r.id, r.email])); },
        async erase(appId, userId) { const o = await svc.removeAll({ appId, userId }); if (!o.ok) return { ok: false, code: 'files_not_removed' }; await db.pool.query('delete from platform.end_users where app_id = $1 and id = $2', [appId, userId]); return { ok: true, files: o.files }; },
    };
    const limiter = createLimiter({ store: stores.limiterStore }); const globalAiLimiter = createLimiter({ store: stores.limiterStore, dailySpendMicros: 1e9 });
    const make = (inboxEnabled) => http.createServer(createHandler({
        inboxEnabled, dataExecutor: ex, dataAdmin: createDataAdmin({ appStore: stores.appStore, executor: ex, people }), appStore: stores.appStore, secretStore: stores.secretStore, limiter, globalAiLimiter, meter: createMeter({ sink: stores.usageSink }),
        fetchImpl: async () => new Response('{}'), resolve: async () => ['93.184.216.34'], openRouterKey: 'sk-or-v1-FAKE', baseDomain: 'vibebuild.cc', adminToken: TOKEN,
        upsertApp: stores.upsertApp, ensureApp: stores.ensureApp, setEnabled: stores.setEnabled, setDomains: stores.setDomains, limiterStore: stores.limiterStore,
    }));
    server = make(true); server2 = make(false);
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); port = server.address().port;
    await new Promise((r) => server2.listen(0, '127.0.0.1', r)); port2 = server2.address().port;
});
after(async () => { server?.close(); server2?.close(); await pool?.end().catch(() => {}); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); await f(c); });
const call = async (method, path, body, p = port) => { const r = await fetch(`http://127.0.0.1:${p}/admin/apps/${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'fly-client-ip': '9.9.9.9' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };

t('the maker reads an inbox table with each person\'s sign-in address and no internal id; a public table still shows no one', async () => {
    const o = await call('GET', `${APP}/data/orders`); assert.equal(o.status, 200);
    assert.deepEqual(o.body.rows.map((r) => [r.item, r.submitter]).sort(), [['cake', 'ann@example.com'], ['soup', 'bob@example.com'], ['tea', 'ann@example.com']]);
    assert.ok(o.body.rows.every((r) => !('user_id' in r))); assert.ok(o.body.columns.some((c) => c.name === 'submitter'));
    const w = await call('GET', `${APP}/data/wall`); assert.ok(w.body.rows.every((r) => !('user_id' in r) && !('submitter' in r)));
    assert.ok(!JSON.stringify(w.body).includes('@'));
    assert.equal((await call('GET', `${APP}/data/notes`)).status, 403);
    const ov = await call('GET', `${APP}/data`); assert.deepEqual(ov.body.tables.map((x) => [x.name, x.viewable, !!x.people]).sort(), [['notes', false, false], ['orders', true, true], ['wall', true, false]]);
});

t('deleting one row of an inbox table removes just that row', async () => {
    const soup = (await call('GET', `${APP}/data/orders`)).body.rows.find((r) => r.item === 'soup');
    assert.equal((await call('DELETE', `${APP}/data/orders?id=${soup.id}`)).status, 200);
    assert.equal((await call('GET', `${APP}/data`)).body.tables.find((x) => x.name === 'orders').rows, 2);
});

t('deleting a person: their rows in every table, their files and their account go; other people and other tables stay; only from an inbox row', async () => {
    const rows = (await call('GET', `${APP}/data/orders`)).body.rows; const tea = rows.find((r) => r.item === 'tea');
    assert.equal((await call('DELETE', `${APP}/data/_person?table=wall&id=${tea.id}`)).status, 403);
    assert.equal((await call('DELETE', `${APP}/data/_person?table=orders&id=nope`)).status, 400);
    const r = await call('DELETE', `${APP}/data/_person?table=orders&id=${tea.id}`); assert.deepEqual([r.status, r.body], [200, { rows: 4, files: 1 }]);
    assert.deepEqual(deletes, ['DELETE']);
    const ov = (await call('GET', `${APP}/data`)).body.tables; assert.deepEqual(Object.fromEntries(ov.map((x) => [x.name, x.rows])), { orders: 0, wall: 0, notes: 1 });
    assert.equal((await db.pool.query('select count(*)::int n from platform.end_users where app_id = $1', [APP])).rows[0].n, 1);
    assert.equal((await db.pool.query('select count(*)::int n from platform.files where app_id = $1', [APP])).rows[0].n, 0);
    assert.equal((await call('DELETE', `${APP}/data/_person?table=orders&id=${tea.id}`)).status, 404); // repeating finds nothing
});

t('the schema route refuses inbox while the switch is off and takes it while on', async () => {
    const body = { spec: T({ orders2: inbox }) };
    let r = await call('POST', `${APP}/schema`, body, port2); assert.deepEqual([r.status, r.body.error, r.body.errors], [400, 'invalid_schema', [{ code: 'bad_access', table: 'orders2' }]]);
    r = await call('POST', `${APP}/schema/plan`, body, port2); assert.equal(r.status, 400);
    r = await call('POST', `${APP}/schema/plan`, body); assert.equal(r.status, 200); // on: planned (it would drop the other tables, shown as destructive)
    assert.ok(r.body.destructive.some((d) => d.kind === 'drop_table'));
});
