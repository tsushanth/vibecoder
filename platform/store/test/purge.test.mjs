import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { scratchDb, masterKey } from './helpers.mjs';
import { createPgStores } from '../pg.js';
import { createAppPurger } from '../purge.js';
import { createDataExecutor } from '../../data/executor.js';
import { validateSpec } from '../../data/schema.js';
import { createAuthStore } from '../../auth/pgStore.js';
import { createStorageStore } from '../../storage/pgStore.js';
import { createStorageService } from '../../storage/service.js';
import { createHandler } from '../../proxy-app/server.js';
import { createLimiter } from '../../vibe-proxy/limits.js';
import { createMeter } from '../../vibe-proxy/meter.js';

// Deleting an app removes its end-user data. The proxy's login is NOT a superuser and cannot inherit the app roles, as in production.
const R2 = { host: 'acct.r2.cloudflarestorage.com', bucket: 'vibe-files', accessKeyId: 'AKIDTEST0000000000', secretAccessKey: 'SECRETTEST'.padEnd(40, 'x') };
const TOKEN = 'admin-token-' + 'x'.repeat(40);
let db, skip, pool, stores, ex, storeFiles, auth, calls, nextStatus, svc, purge, server, port;
const fetchImpl = async (url, init) => { calls.push({ method: init?.method, url: String(url) }); if (nextStatus === 'throw') throw new Error('net'); return new Response(nextStatus === 204 ? null : '', { status: nextStatus }); };
const spec = validateSpec({ version: 1, tables: { notes: { access: 'owner', columns: { body: { type: 'text' } } } } }).spec;

async function seed(appId) {
    await stores.upsertApp({ appId, enabled: true, manifest: null });
    await stores.secretStore.set(appId, 'API_KEY', 'a-secret-value');
    await ex.applySchema({ appId, spec });
    const u = await auth.upsertUser({ appId, email: `${appId}@example.com` });
    const uid = u.id ?? u;
    assert.equal((await ex.run(appId, { text: 'insert into "notes" ("body", "user_id") values ($1, $2)', values: ['hello', uid] })).ok, true);
    await storeFiles.reserve({ id: crypto.randomUUID(), appId, userId: uid, objectKey: `${appId}/${uid}/f1-a.png`, name: 'a.png', contentType: 'image/png', bytes: 10, isPublic: false, maxAppBytes: 1e6, maxAppFiles: 10 });
    await db.pool.query("insert into platform.usage_events (ts, day, app_id, connector, status) values (now(), current_date, $1, 'x', 200)", [appId]);
    return uid;
}
const count = async (sql, p) => Number((await db.pool.query(sql, p)).rows[0].n);
const schemaExists = async (appId) => count("select count(*) n from pg_namespace n join platform.app_dbs d on d.schema_name = n.nspname where d.app_id = $1", [appId]);

before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    await db.admin.query("do $$ begin if not exists (select 1 from pg_roles where rolname='proxy_sim') then create role proxy_sim login in role vibe_proxy; end if; end $$");
    stores = createPgStores({ pool: db.pool, masterKey: masterKey() });
    pool = db.connFor({ user: 'proxy_sim', max: 4 });
    ex = createDataExecutor({ pool });
    auth = createAuthStore({ pool: db.pool });
    storeFiles = createStorageStore({ pool: db.pool });
    svc = createStorageService({ store: storeFiles, r2: R2, fetchImpl });
    purge = createAppPurger({ stores, executor: ex, storageService: svc, storageStore: storeFiles });
    const limiter = createLimiter({ store: stores.limiterStore }); const globalAiLimiter = createLimiter({ store: stores.limiterStore, dailySpendMicros: 1e9 });
    server = http.createServer(createHandler({
        purgeApp: purge, dataExecutor: ex, appStore: stores.appStore, secretStore: stores.secretStore, limiter, globalAiLimiter, meter: createMeter({ sink: stores.usageSink }),
        fetchImpl: async () => new Response('{}'), resolve: async () => ['93.184.216.34'], openRouterKey: 'sk-or-v1-FAKE', baseDomain: 'vibebuild.cc',
        adminToken: TOKEN, upsertApp: stores.upsertApp, ensureApp: stores.ensureApp, setEnabled: stores.setEnabled, setDomains: stores.setDomains, limiterStore: stores.limiterStore,
    }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); port = server.address().port;
});
after(async () => { server?.close(); await pool?.end().catch(() => {}); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); calls = []; nextStatus = 204; await f(c); });
const del = (appId, token = TOKEN) => fetch(`http://127.0.0.1:${port}/admin/apps/${appId}`, { method: 'DELETE', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'fly-client-ip': '7.7.7.7' } });

t('the proxy login can drop an app schema through the app role, with no extra privilege', async () => {
    await seed('drop-a'); await seed('keep-b');
    assert.equal(await schemaExists('drop-a'), 1);
    const r = await purge('drop-a');
    assert.deepEqual({ ok: r.ok, existed: r.existed, files: r.files, schema: r.schema }, { ok: true, existed: true, files: 1, schema: true });
    // everything of drop-a is gone
    for (const [tbl] of [['apps'], ['end_users'], ['files'], ['app_secrets'], ['app_dbs'], ['usage_events'], ['sessions']]) assert.equal(await count(`select count(*) n from platform.${tbl} where app_id = $1`, ['drop-a']), 0, tbl);
    assert.equal(await count("select count(*) n from pg_namespace where nspname in (select schema_name from platform.app_dbs) "), 1);
    // the object was deleted in the object store once
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 1);
    assert.match(calls[0].url, /drop-a%2F|drop-a\//);
    // another app is untouched, schema and rows
    assert.equal(await schemaExists('keep-b'), 1);
    assert.equal(await count('select count(*) n from platform.end_users where app_id = $1', ['keep-b']), 1);
    assert.equal(await count('select count(*) n from platform.files where app_id = $1', ['keep-b']), 1);
    assert.deepEqual((await ex.run('keep-b', { text: 'select count(*)::int n from "notes"', values: [] })), { ok: true, rows: [{ n: 1 }] });
});

t('purging again, or an app that never existed, is a harmless no-op', async () => {
    assert.deepEqual(await purge('drop-a'), { ok: true, existed: false, files: 0, schema: false });
    assert.deepEqual(await purge('never-was'), { ok: true, existed: false, files: 0, schema: false });
});

t('a failing object store stops the purge with the app, its record and its schema still in place; a retry completes it', async () => {
    await seed('flaky');
    nextStatus = 500;
    assert.deepEqual(await purge('flaky'), { ok: false, code: 'files_not_removed' });
    assert.equal(await count('select count(*) n from platform.files where app_id = $1', ['flaky']), 1);
    assert.equal(await schemaExists('flaky'), 1);
    assert.equal((await stores.appStore.get('flaky')).enabled, false); // switched off, so nothing new arrives meanwhile
    nextStatus = 'throw';
    assert.equal((await purge('flaky')).ok, false);
    nextStatus = 204;
    assert.equal((await purge('flaky')).ok, true);
    assert.equal(await count('select count(*) n from platform.apps where app_id = $1', ['flaky']), 0);
});

t('a purge that dropped the schema but failed later can be repeated (schema already gone)', async () => {
    await seed('half');
    await ex.dropAppSchema('half'); // as if the registry delete never happened
    assert.equal(await schemaExists('half'), 0);
    const r = await purge('half'); assert.equal(r.ok, true); assert.equal(r.existed, true);
});

t('without an object store, an app that holds files is not purged (records are never dropped without their objects)', async () => {
    await seed('nostore');
    const p = createAppPurger({ stores, executor: ex, storageService: undefined, storageStore: storeFiles });
    assert.deepEqual(await p('nostore'), { ok: false, code: 'storage_unavailable' });
    assert.equal(await count('select count(*) n from platform.files where app_id = $1', ['nostore']), 1);
    assert.equal((await purge('nostore')).ok, true);
});

t('admin route: needs the token, answers 404 for an unknown app and 200 with counts only for a known one', async () => {
    assert.equal((await del('anything', null)).status, 401);
    assert.equal((await del('anything', 'wrong')).status, 401);
    assert.equal((await del('ghost-app')).status, 404);
    await seed('via-http');
    const r = await del('via-http'); assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { purged: true, files: 1, schema: true });
    assert.equal(await count('select count(*) n from platform.apps where app_id = $1', ['via-http']), 0);
});

t('admin route answers 503 and keeps the data when files could not be removed', async () => {
    await seed('via-fail'); nextStatus = 500;
    const r = await del('via-fail'); assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'files_not_removed' });
    assert.equal(await count('select count(*) n from platform.apps where app_id = $1', ['via-fail']), 1);
});
