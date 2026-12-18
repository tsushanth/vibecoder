// Anonymous sends to a `submit` table over HTTP against Postgres: a first-time visitor sends an order with no sign-in, never reads anyone
// else's, reads back their own with the receipt; the maker reads them all; the spam guards hold (data/submit.js).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { startServer } from '../start.js';
import { createPgStores } from '../../store/pg.js';
import { createDataExecutor } from '../../data/executor.js';
import { validateSpec } from '../../data/schema.js';
import { createMakerStore, makerTag } from '../../auth/maker.js';
import { loadConfig } from '../config.js';

const SPEC = { version: 1, tables: { orders: { access: 'submit', columns: { name: { type: 'text', required: true }, contact: { type: 'text', required: true }, items: { type: 'text', required: true } } } } };
let db, skip, MK, mails = [], srv, proxyPool, logs = [];
const fetchImpl = async (url, init) => { if (String(url).startsWith('https://api.resend.com/')) mails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); };
const cfg = (extra = {}) => loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: 'admin-' + 'z'.repeat(40), RESEND_API_KEY: 're_testkey12345', AUTH_MAIL_FROM: 'login@mail.vibebuild.cc', PER_IP_PER_MIN: '1000', MAKER_ROLE_ENABLED: 'true', SUBMIT_ENABLED: 'true', SUBMIT_MIN_MS: '400', ...extra });
before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    MK = masterKey();
    await db.admin.query("do $$ begin if not exists (select 1 from pg_roles where rolname='proxy_sim') then create role proxy_sim login in role vibe_proxy; end if; end $$");
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    await stores.upsertApp({ appId: 'cafe', enabled: true });
    proxyPool = db.connFor({ user: 'proxy_sim', max: 6 });
    const ex = createDataExecutor({ pool: proxyPool });
    const v = validateSpec(SPEC, { allowSubmit: true });
    assert.equal(v.ok, true);
    assert.equal((await ex.applySchema({ appId: 'cafe', spec: v.spec })).ok, true);
    assert.equal(await createMakerStore({ pool: db.pool }).set('cafe', makerTag(MK, 'cafe', 'maker@example.com')), true);
    srv = await startServer(cfg(), { pool: proxyPool, listenPort: 0, fetchImpl, log: (l) => logs.push(l) });
});
after(async () => { await srv?.close(); await proxyPool?.end().catch(() => {}); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); mails.length = 0; await f(c); });
let n = 10;
const post = (path, body, { token, ip } = {}) => fetch(`http://127.0.0.1:${srv.port}/cafe/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': ip || `9.8.${++n}.1`, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const dbq = async (body, o) => { const r = await post('db', body, o); return { status: r.status, ...(await r.json()) }; };
const signIn = async (email) => {
    await post('auth/request', { email });
    const link = new URL(/https:\/\/\S+/.exec(mails.at(-1).text)[0]).searchParams.get('vibe_login');
    return (await (await post('auth/consume', { token: link })).json()).token;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const count = async () => {
    const schema = (await db.pool.query("select schema_name from platform.app_dbs where app_id = 'cafe'")).rows[0].schema_name;
    return (await db.pool.query(`select count(*)::int as n from "${schema}".orders`)).rows[0].n;
};

t('a first-time visitor sends an order with no sign-in; the maker sees it; the visitor reads back only their own', async () => {
    const ip = '10.0.0.1';
    const { token } = await dbq({ op: 'form' }, { ip });
    await sleep(450);
    const sent = await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Ana', contact: '+34 612 345 678', items: '2 croissants' }], form: { t: token, hp: '' } }, { ip });
    assert.equal(sent.status, 200, JSON.stringify(sent));
    assert.ok(sent.receipt && sent.id);
    // someone else sends too
    const t2 = (await dbq({ op: 'form' })).token; await sleep(450);
    assert.equal((await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Bo', contact: 'bo@example.com', items: 'tea' }], form: { t: t2 } })).status, 200);
    // the visitor: no list, no read of others; their own row through the receipt
    assert.deepEqual(await dbq({ op: 'select', table: 'orders' }, { ip }), { status: 401, error: 'unauthenticated' });
    const stranger = await signIn('stranger@example.com');
    assert.deepEqual(await dbq({ op: 'select', table: 'orders' }, { token: stranger }), { status: 403, error: 'maker_only' });
    const mine = await dbq({ op: 'receipt', table: 'orders', receipt: sent.receipt }, { ip });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.rows.map((r) => [r.name, r.items]), [['Ana', '2 croissants']]);
    assert.equal('user_id' in mine.rows[0], false);
    // the maker reads everything, names and contacts included
    const maker = await signIn('maker@example.com');
    const all = await dbq({ op: 'select', table: 'orders', order: [{ col: 'name', dir: 'asc' }] }, { token: maker });
    assert.equal(all.status, 200);
    assert.deepEqual(all.rows.map((r) => [r.name, r.contact]), [['Ana', '+34 612 345 678'], ['Bo', 'bo@example.com']]);
    assert.equal(all.rows.every((r) => r.user_id === null), true, 'no send is tied to a sign-in');
});

t('a filled honeypot answers 200 and stores nothing; too fast, duplicate and bad contacts are refused and logged by reason', async () => {
    const before = await count();
    const { token } = await dbq({ op: 'form' });
    const tooFast = await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Cy', contact: 'cy@example.com', items: 'x' }], form: { t: token } });
    assert.deepEqual([tooFast.status, tooFast.error], [400, 'too_fast']);
    await sleep(450);
    const bot = await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Cy', contact: 'cy@example.com', items: 'x' }], form: { t: token, hp: 'buy pills' } });
    assert.equal(bot.status, 200);
    assert.ok(bot.receipt);
    assert.equal(await count(), before, 'the honeypot stored nothing');
    assert.equal((await dbq({ op: 'receipt', table: 'orders', receipt: bot.receipt })).status, 404);
    const bad = await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Cy', contact: '12', items: 'x' }], form: { t: token } });
    assert.deepEqual([bad.status, bad.error], [400, 'contact_invalid']);
    const first = await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Cy', contact: 'cy@example.com', items: 'y' }], form: { t: token } });
    assert.equal(first.status, 200);
    const dup = await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Cy', contact: 'cy@example.com', items: 'y' }], form: { t: token } });
    assert.deepEqual([dup.status, dup.error], [409, 'duplicate']);
    assert.equal(await count(), before + 1);
    const rejects = logs.map((l) => JSON.parse(l)).filter((l) => l.event === 'submit_reject').map((l) => l.reason);
    for (const r of ['too_fast', 'honeypot', 'contact_invalid', 'duplicate']) assert.ok(rejects.includes(r), r);
    assert.equal(logs.join('\n').includes('cy@example.com'), false, 'the log never holds what was sent');
});

t('5 sends per address in 10 minutes, then 429', async () => {
    const ip = '10.0.0.77';
    const { token } = await dbq({ op: 'form' }, { ip }); await sleep(450);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await dbq({ op: 'insert', table: 'orders', rows: [{ name: 'Di', contact: 'di@example.com', items: `n${i}` }], form: { t: token } }, { ip })).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

t('with SUBMIT_ENABLED off, a new submit table cannot be made, and one already made keeps working', async () => {
    const off = await startServer(cfg({ SUBMIT_ENABLED: '' }), { pool: proxyPool, listenPort: 0, fetchImpl });
    try {
        const admin = (path, body) => fetch(`http://127.0.0.1:${off.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin-' + 'z'.repeat(40) }, body: JSON.stringify(body) });
        const r = await admin('/admin/apps/cafe/schema', { spec: { version: 1, tables: { ...SPEC.tables, bookings: { ...SPEC.tables.orders } } } });
        assert.equal(r.status, 400);
        assert.match(await r.text(), /bad_access/);
        const p = (body) => fetch(`http://127.0.0.1:${off.port}/cafe/db`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': '10.1.1.1' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, ...(await x.json()) }));
        const { token } = await p({ op: 'form' }); await sleep(450);
        assert.equal((await p({ op: 'insert', table: 'orders', rows: [{ name: 'Ed', contact: 'ed@example.com', items: 'z' }], form: { t: token } })).status, 200);
    } finally { await off.close(); }
});
