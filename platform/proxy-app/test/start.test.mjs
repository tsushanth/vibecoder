import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { startServer, makePool } from '../start.js';
import { createPgStores } from '../../store/pg.js';
import { loadConfig } from '../config.js';
import { freeFixedPort } from './ports.mjs';

const ADMIN_T = 'admin-' + 'z'.repeat(40);
let db, skip, MK;
before(async () => { db = await scratchDb(); if (db.unavailable) skip = db.unavailable; MK = masterKey(); });
after(async () => { if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); await f(c); });
const cfg = (extra = {}) => loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: ADMIN_T, ...extra });
const fakeFetch = (log) => async (url, init) => { log.push(String(url)); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.002 } }), { status: 200, headers: { 'content-type': 'application/json' } }); };
// Every started server is closed after its test even when an assertion failed first; a server left listening keeps the
// test process alive (the suite runs without --test-force-exit).
const open = new Set();
const track = (s) => { const close = s.close; open.add(s); s.close = async () => { open.delete(s); return close(); }; return s; };
afterEach(async () => { for (const s of [...open]) await s.close(); });
const boot = async (extra, deps = {}) => track(await startServer(cfg(extra), { pool: db.pool, listenPort: 0, resolve: async () => ['93.184.216.34'], ...deps }));
const url = (s, p) => `http://127.0.0.1:${s.port}${p}`;
const post = (s, p, body, ip = '9.9.9.9') => fetch(url(s, p), { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': ip }, body: JSON.stringify(body) });
const ask = { messages: [{ role: 'user', content: 'hi' }] };

t('boots against a migrated database and answers /health', async () => {
    const s = await boot(); const r = await fetch(url(s, '/health'));
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true }); await s.close();
});

t('refuses to start when the platform schema is missing and says to run the migration', async () => {
    const empty = new pg.Pool({ host: 'localhost', user: process.env.USER, database: 'postgres', max: 1 });
    try {
        await assert.rejects(() => startServer(cfg(), { pool: empty, listenPort: 0 }), /migrat/i);
    } finally { await empty.end(); }
});

t('refuses to start when the database cannot be reached, without printing the connection string', async () => {
    const dead = new pg.Pool({ connectionString: 'postgres://nobody:SuperSecretPw@127.0.0.1:1/none', max: 1, connectionTimeoutMillis: 500 });
    try { await assert.rejects(() => startServer(cfg(), { pool: dead, listenPort: 0 }), (e) => !e.message.includes('SuperSecretPw')); } finally { await dead.end().catch(() => {}); }
});

t('unknown apps are 404 and disabled apps 403 over the real wiring', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    await stores.upsertApp({ appId: 'offapp', enabled: false });
    const s = await boot();
    assert.equal((await post(s, '/nobody/api', { connector: 'nws', method: 'GET', path: '/points/1,1' })).status, 404);
    assert.equal((await post(s, '/offapp/api', { connector: 'nws', method: 'GET', path: '/points/1,1' })).status, 403);
    await s.close();
});

t('the per-app AI daily cap comes from APP_AI_DAILY_MICROS', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK }); await stores.upsertApp({ appId: 'capapp', enabled: true });
    const log = []; const s = await boot({ APP_AI_DAILY_MICROS: '3000' }, { fetchImpl: fakeFetch(log) });
    assert.equal((await post(s, '/capapp/ai', ask)).status, 200);   // 2000
    assert.equal((await post(s, '/capapp/ai', ask)).status, 200);   // 4000, now over the cap
    const r = await post(s, '/capapp/ai', ask);
    assert.equal(r.status, 429); assert.deepEqual(((j) => [j.error, j.reason])(await r.json()), ['ai_limit_reached', 'spend_cap']); assert.equal(log.length, 2); await s.close();
});

t('the platform-wide AI cap comes from PLATFORM_AI_DAILY_MICROS and stops every app', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    await stores.upsertApp({ appId: 'plat1', enabled: true }); await stores.upsertApp({ appId: 'plat2', enabled: true });
    await db.pool.query("delete from platform.limiter_counters where key like 'spend:__platform_ai__%'"); // earlier tests spent against the shared platform counter
    const log = []; const s = await boot({ PLATFORM_AI_DAILY_MICROS: '3000' }, { fetchImpl: fakeFetch(log) });
    await post(s, '/plat1/ai', ask); await post(s, '/plat2/ai', ask);
    const r = await post(s, '/plat1/ai', ask, '8.8.8.8');
    assert.equal(r.status, 429); assert.deepEqual(((j) => [j.error, j.reason])(await r.json()), ['ai_limit_reached', 'platform_ai_cap']); assert.equal(log.length, 2); await s.close();
});

t('the per-IP rate limit comes from PER_IP_PER_MIN', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK }); await stores.upsertApp({ appId: 'rateapp', enabled: true });
    // the limiter counts per clock minute: start well inside one, or the third request can land in a fresh window under load
    if (Date.now() % 60_000 > 45_000) await new Promise((r) => setTimeout(r, 60_000 - (Date.now() % 60_000) + 50));
    const s = await boot({ PER_IP_PER_MIN: '2' });
    const codes = []; for (let i = 0; i < 3; i++) codes.push((await post(s, '/rateapp/api', { connector: 'nws', method: 'GET', path: '/points/1,1' }, '4.4.4.4')).status);
    assert.equal(codes[2], 429); await s.close();
});

t('close stops listening so the port refuses new connections', async () => {
    const s = await boot(); await s.close();
    await assert.rejects(() => fetch(url(s, '/health')));
});

t('startServer does not log secrets while booting', async () => {
    const lines = []; const orig = console.log; console.log = (...a) => lines.push(a.join(' '));
    try { const s = await boot(); await post(s, '/nobody/api', {}); await s.close(); } finally { console.log = orig; }
    const out = lines.join('\n'); for (const bad of [MK, 'sk-or-v1-FAKE']) assert.equal(out.includes(bad), false);
});

t('a database error that contains a password is never surfaced in the startup error', async () => {
    const leaky = { query: async () => { throw new Error('password authentication failed for user "x" password=SuperSecretPw'); }, end: async () => {} };
    await assert.rejects(() => startServer(cfg(), { pool: leaky, listenPort: 0 }), (e) => !e.message.includes('SuperSecretPw') && /database/i.test(e.message));
});

t('without a listenPort override the server binds the configured PORT', async () => {
    const port = await freeFixedPort();
    const s = track(await startServer(cfg({ PORT: String(port) }), { pool: db.pool, resolve: async () => ['93.184.216.34'] }));
    assert.equal(s.port, port);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    await s.close();
});

t('an explicit listenPort of 0 picks a free port, not the configured one', async () => {
    const s = await boot(); assert.notEqual(s.port, 8080); await s.close();
});

t('the admin API is wired from PROXY_ADMIN_TOKEN: a secret set over HTTP is stored encrypted and usable', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK }); await stores.upsertApp({ appId: 'wiredapp', enabled: true });
    const s = await boot();
    const put = (tok) => fetch(url(s, '/admin/apps/wiredapp/secrets/WIRED_KEY'), { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}`, 'fly-client-ip': '3.3.3.3' }, body: JSON.stringify({ value: 'WiredSecretValue123456' }) });
    assert.equal((await put('wrong-token')).status, 401);
    assert.equal((await put(ADMIN_T)).status, 204);
    assert.equal(await stores.secretStore.get('wiredapp', 'WIRED_KEY'), 'WiredSecretValue123456');
    await s.close();
});

test('makePool builds a pool limited to the configured size with timeouts, without connecting', async () => {
    const pool = makePool(cfg({ DB_POOL_MAX: '3' }));
    try {
        assert.equal(pool.options.max, 3);
        assert.ok(pool.options.connectionTimeoutMillis > 0 && pool.options.connectionTimeoutMillis <= 10000);
        assert.ok(pool.options.idleTimeoutMillis > 0);
        assert.equal(pool.totalCount, 0);
    } finally { await pool.end(); }
});

t('without an injected pool startServer builds its own from the config: DATABASE_URL, the configured size, and closes it on close', async () => {
    const s = track(await startServer(cfg({ DATABASE_URL: `postgres://${process.env.USER}@localhost/${db.name}`, DB_POOL_MAX: '2' }), { listenPort: 0, resolve: async () => ['93.184.216.34'] }));
    assert.equal(s.pool.options.max, 2);
    assert.equal((await fetch(url(s, '/health'))).status, 200);
    await s.close();
    assert.equal(s.pool.ended, true);
});

t('the started server wires ensure and enabled: an app can be created and switched off with the admin token', async () => {
    const s = await boot();
    const admin = (path, body) => fetch(url(s, path), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_T}`, 'fly-client-ip': '2.2.2.2' }, body: body && JSON.stringify(body) });
    assert.equal((await admin('/admin/apps/wired-ensure/ensure')).status, 204);
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    assert.equal((await stores.appStore.get('wired-ensure')).enabled, true);
    assert.equal((await admin('/admin/apps/wired-ensure/enabled', { enabled: false })).status, 204);
    assert.equal((await stores.appStore.get('wired-ensure')).enabled, false);
    await s.close();
});

t('the started server wires setDomains', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK }); await stores.upsertApp({ appId: 'wired-dom', enabled: true });
    const s = await boot();
    const r = await fetch(url(s, '/admin/apps/wired-dom/domains'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_T}`, 'fly-client-ip': '2.2.2.2' }, body: JSON.stringify({ domains: ['wired.example.com'] }) });
    assert.equal(r.status, 204); assert.deepEqual((await stores.appStore.get('wired-dom')).domains, ['wired.example.com']);
    await s.close();
});

t('per-maker AI budget over the real wiring: the owner route, the cap across apps, the 80% notice the backend picks up', async () => {
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    for (const id of ['mk-a1', 'mk-a2', 'mk-b1']) await stores.upsertApp({ appId: id, enabled: true });
    await db.pool.query("delete from platform.limiter_counters where key like 'spend:__platform_ai__%' or key like 'maker%'");
    await db.pool.query("delete from platform.maker_ai_warnings");
    const log = []; const s = await boot({ MAKER_AI_DAILY_MICROS: '5000', MAKER_AI_DAILY_MICROS_PRO: '25000' }, { fetchImpl: fakeFetch(log) });
    const admin = (p, method = 'GET', body) => fetch(url(s, p), { method, headers: { authorization: `Bearer ${ADMIN_T}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal((await admin('/admin/apps/mk-a1/owner', 'POST', { owner: 'someone@example.com' })).status, 400, 'an email is not an owner id');
    assert.equal((await admin('/admin/apps/mk-a1/owner', 'POST', { owner: 'user-a', tier: 'gold' })).status, 400);
    assert.equal((await admin('/admin/apps/nope-app/owner', 'POST', { owner: 'user-a' })).status, 404);
    for (const [app, owner] of [['mk-a1', 'user-a'], ['mk-a2', 'user-a'], ['mk-b1', 'user-b']]) assert.equal((await admin(`/admin/apps/${app}/owner`, 'POST', { owner, tier: 'free' })).status, 204);
    // 2000 per call: a1 + a2 + a1 = 6000 >= 5000
    for (const app of ['mk-a1', 'mk-a2', 'mk-a1']) assert.equal((await post(s, `/${app}/ai`, ask)).status, 200, app);
    const r = await post(s, '/mk-a2/ai', ask);
    assert.equal(r.status, 429); assert.equal((await r.json()).reason, 'maker_ai_cap');
    assert.equal((await post(s, '/mk-b1/ai', ask)).status, 200, 'another maker is not affected');
    const w = (await (await admin('/admin/maker-ai/warnings')).json()).warnings;
    assert.equal(w.length, 1); assert.equal(w[0].owner, 'user-a'); assert.equal(w[0].budgetMicros, 5000); assert.ok(w[0].spentMicros >= 4000);
    assert.deepEqual(await (await admin('/admin/maker-ai/warnings/ack', 'POST', { owner: 'user-a', day: w[0].day })).json(), { acked: true });
    assert.deepEqual((await (await admin('/admin/maker-ai/warnings')).json()).warnings, []);
    // Pro moves every app of the account to the Pro budget
    assert.equal((await admin('/admin/apps/mk-a1/owner', 'POST', { owner: 'user-a', tier: 'pro' })).status, 204);
    assert.equal((await db.pool.query("select tier from platform.app_owners where app_id = 'mk-a2'")).rows[0].tier, 'pro');
    assert.equal((await post(s, '/mk-a2/ai', ask)).status, 200);
    assert.equal((await admin('/admin/apps/mk-a1/owner', 'POST', { owner: null })).status, 204);
    assert.equal((await db.pool.query("select count(*)::int as n from platform.app_owners where app_id = 'mk-a1'")).rows[0].n, 0);
    await s.close();
});
