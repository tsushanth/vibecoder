import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { createPgStores } from '../../store/pg.js';
import { createDataExecutor, isSafeStatement } from '../executor.js';
import { createDataAdmin } from '../adminData.js';
import { validateSpec } from '../schema.js';
import { buildAdminQuery } from '../query.js';
import { createHandler } from '../../proxy-app/server.js';
import { createLimiter } from '../../vibe-proxy/limits.js';
import { createMeter } from '../../vibe-proxy/meter.js';

// The maker's dashboard reads: counts for every table, rows only where other people can already see them, paged, cut, no user ids.
const TOKEN = 'admin-token-' + 'x'.repeat(40);
const RAW = { version: 1, tables: {
    posts: { access: 'public_read', columns: { body: { type: 'text', required: true }, role: { type: 'text' }, score: { type: 'integer' }, meta: { type: 'json' } } },
    board: { access: 'authenticated', columns: { note: { type: 'text' } } },
    mine: { access: 'owner', columns: { diary: { type: 'text' } } },
    hidden: { access: 'private', columns: { v: { type: 'text' } } },
} };
const APP = 'dash-app';
let db, skip, pool, ex, server, port, spec, schema;
const U1 = randomUUID();

before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    await db.admin.query("do $$ begin if not exists (select 1 from pg_roles where rolname='proxy_sim') then create role proxy_sim login in role vibe_proxy; end if; end $$");
    const stores = createPgStores({ pool: db.pool, masterKey: masterKey() });
    await stores.upsertApp({ appId: APP, enabled: true }); await stores.upsertApp({ appId: 'no-db', enabled: true });
    pool = db.connFor({ user: 'proxy_sim', max: 4 }); ex = createDataExecutor({ pool });
    spec = validateSpec(RAW).spec; schema = await ex.ensure(APP);
    assert.equal((await ex.applySchema({ appId: APP, spec })).ok, true);
    const ins = (text, values) => ex.run(APP, { text, values });
    for (let i = 0; i < 120; i++) await ins('insert into "posts" ("body", "score", "user_id") values ($1, $2, $3)', [`post ${i}`, i, U1]);
    await ins('insert into "posts" ("body", "role", "meta", "user_id") values ($1, $2, $3, $4)', ['=cmd|calc!A1 <script>alert(1)</script>', 'admin', '{"a":1}', U1]);
    await ins('insert into "posts" ("body", "user_id") values ($1, $2)', ['x'.repeat(5000), U1]);
    await ins('insert into "board" ("note", "user_id") values ($1, $2)', ['hello board', U1]);
    await ins('insert into "mine" ("diary", "user_id") values ($1, $2)', ['dear diary, secret', U1]);
    await ins('insert into "hidden" ("v", "user_id") values ($1, $2)', ['nobody sees this', U1]);
    const limiter = createLimiter({ store: stores.limiterStore }); const globalAiLimiter = createLimiter({ store: stores.limiterStore, dailySpendMicros: 1e9 });
    server = http.createServer(createHandler({
        dataExecutor: ex, dataAdmin: createDataAdmin({ appStore: stores.appStore, executor: ex }), appStore: stores.appStore, secretStore: stores.secretStore, limiter, globalAiLimiter, meter: createMeter({ sink: stores.usageSink }),
        fetchImpl: async () => new Response('{}'), resolve: async () => ['93.184.216.34'], openRouterKey: 'sk-or-v1-FAKE', baseDomain: 'vibebuild.cc', adminToken: TOKEN,
        upsertApp: stores.upsertApp, ensureApp: stores.ensureApp, setEnabled: stores.setEnabled, setDomains: stores.setDomains, limiterStore: stores.limiterStore,
    }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); port = server.address().port;
});
after(async () => { server?.close(); await pool?.end().catch(() => {}); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); await f(c); });
const call = async (method, path, token = TOKEN) => { const r = await fetch(`http://127.0.0.1:${port}/admin/apps/${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'fly-client-ip': '9.9.9.9' } }); return { status: r.status, body: await r.json().catch(() => null) }; };

t('needs the admin token', async () => { assert.equal((await call('GET', `${APP}/data`, null)).status, 401); assert.equal((await call('GET', `${APP}/data`, 'nope')).status, 401); });

t('overview: every table with its access and exact row count, viewable only where the rows are already public to other people', async () => {
    const r = await call('GET', `${APP}/data`); assert.equal(r.status, 200);
    const by = Object.fromEntries(r.body.tables.map((x) => [x.name, x]));
    assert.deepEqual(Object.keys(by).sort(), ['board', 'hidden', 'mine', 'posts']);
    assert.deepEqual([by.posts.rows, by.board.rows, by.mine.rows, by.hidden.rows], [122, 1, 1, 1]);
    assert.deepEqual([by.posts.viewable, by.board.viewable, by.mine.viewable, by.hidden.viewable], [true, true, false, false]);
    assert.deepEqual(by.board.columns.map((c) => c.name), ['id', 'created_at', 'note']);
    assert.ok(!JSON.stringify(r.body).includes('dear diary'));
});

t('rows are paged 50 at a time, newest first, with a next-page flag, and carry no user id', async () => {
    const a = await call('GET', `${APP}/data/posts?limit=50&offset=0`); assert.equal(a.status, 200);
    assert.equal(a.body.rows.length, 50); assert.equal(a.body.hasMore, true);
    const c = await call('GET', `${APP}/data/posts?limit=50&offset=100`); assert.equal(c.body.rows.length, 22); assert.equal(c.body.hasMore, false);
    for (const row of a.body.rows) assert.equal('user_id' in row, false);
    const times = a.body.rows.map((x) => Date.parse(x.created_at)); assert.deepEqual([...times].sort((x, y) => y - x), times);
    const ids = new Set([...a.body.rows, ...(await call('GET', `${APP}/data/posts?limit=50&offset=50`)).body.rows, ...c.body.rows].map((x) => x.id)); assert.equal(ids.size, 122);
});

t('long text is cut for the screen and whole for an export; hostile text comes back as plain text', async () => {
    const all = (await call('GET', `${APP}/data/posts?limit=200`)).body.rows;
    const long = all.find((x) => x.body.startsWith('xxxx')); assert.equal(long.body.length, 1000);
    const full = (await call('GET', `${APP}/data/posts?limit=200&cut=20000`)).body.rows.find((x) => x.body.startsWith('xxxx')); assert.equal(full.body.length, 5000);
    const hostile = all.find((x) => x.body.startsWith('=cmd')); assert.equal(hostile.body, '=cmd|calc!A1 <script>alert(1)</script>'); assert.equal(hostile.role, 'admin'); assert.equal(hostile.meta, '{"a": 1}');
    assert.equal((await call('GET', `${APP}/data/posts?cut=5`)).status, 400);
});

t('owner and private tables, unknown tables and bad paging are refused without leaking anything', async () => {
    for (const [path, status, code] of [['mine', 403, 'not_viewable'], ['hidden', 403, 'not_viewable'], ['nothere', 400, 'unknown_table'], ['Bad-Name', 404, 'unknown_table'], ['posts?limit=0', 400, 'bad_limit'], ['posts?limit=201', 400, 'bad_limit'], ['posts?offset=-1', 400, 'bad_offset'], ['posts?offset=100001', 400, 'bad_offset']]) {
        const r = await call('GET', `${APP}/data/${path}`); assert.deepEqual([r.status, r.body.error], [status, code], path);
        assert.ok(!JSON.stringify(r.body).includes('diary'));
    }
});

t('an app that does not exist, or has no database yet, answers 404 and nothing is provisioned', async () => {
    assert.equal((await call('GET', 'ghost/data')).status, 404);
    assert.deepEqual((await call('GET', 'no-db/data')).body, { error: 'no_schema' });
    assert.equal((await db.pool.query("select count(*)::int n from platform.app_dbs where app_id = 'no-db'")).rows[0].n, 0);
});

t('delete removes one row of a viewable table and nothing else; owner tables and bad ids are refused', async () => {
    const row = (await call('GET', `${APP}/data/board`)).body.rows[0];
    assert.equal((await call('DELETE', `${APP}/data/board?id=${row.id}`)).status, 200);
    assert.equal((await call('DELETE', `${APP}/data/board?id=${row.id}`)).status, 404);
    assert.equal((await call('GET', `${APP}/data`)).body.tables.find((x) => x.name === 'board').rows, 0);
    assert.equal((await call('DELETE', `${APP}/data/mine?id=${randomUUID()}`)).status, 403);
    assert.equal((await call('DELETE', `${APP}/data/posts?id=1' or '1'='1`)).status, 400);
    assert.equal((await call('DELETE', `${APP}/data/posts`)).status, 400);
    assert.equal((await call('GET', `${APP}/data`)).body.tables.find((x) => x.name === 'mine').rows, 1);
});

test('builder: every statement it emits passes the executor guard, values are bound, refusals never echo input', () => {
    const sp = validateSpec(RAW).spec;
    const ok = [buildAdminQuery({ spec: sp, schemaName: 'apps_0123456789abcdef0123', request: { op: 'counts' } }), buildAdminQuery({ spec: sp, schemaName: 'apps_0123456789abcdef0123', request: { op: 'page', table: 'posts', limit: 51, offset: 50 } }), buildAdminQuery({ spec: sp, schemaName: 'apps_0123456789abcdef0123', request: { op: 'delete', table: 'board', id: randomUUID() } })];
    for (const b of ok) { assert.equal(b.ok, true); assert.equal(isSafeStatement(b.text), true, b.text); }
    assert.deepEqual(ok[1].values, [51, 50]); assert.equal(ok[2].values.length, 1); assert.ok(!ok[2].text.includes(ok[2].values[0]));
    for (const bad of [{ op: 'page', table: 'posts"; drop table x; --' }, { op: 'page', table: 'mine' }, { op: 'drop' }, { op: 'page', table: 'posts', extra: 1 }, { op: 'delete', table: 'posts', id: "x' or 1=1" }, null, []]) {
        const b = buildAdminQuery({ spec: sp, schemaName: 'apps_0123456789abcdef0123', request: bad }); assert.equal(b.ok, false); assert.match(b.code, /^[a-z_]+$/);
    }
});
