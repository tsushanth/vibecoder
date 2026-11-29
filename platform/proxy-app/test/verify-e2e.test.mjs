// End to end for vibe.verify through the real HTTP server and a throwaway local Postgres: sign-in, admin unlock, quotas, ledger, suppression.
// Every provider and website is a fake behind the injected fetch; no key is real and nothing leaves the machine.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { startServer } from '../start.js';
import { createPgStores } from '../../store/pg.js';
import { loadConfig } from '../config.js';

const ADMIN_T = 'admin-' + 'z'.repeat(40);
let db, skip, MK, mails = [], srvOff, srvNoKeys, srv, vcalls = [], scalls = [], pageHits = [];
const SITE = '<html><body>Write to <a href="mailto:info@acme.example.com">info@acme.example.com</a></body></html>';
const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.resend.com/')) { mails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    if (u.startsWith('https://verifier.example.test/')) { const e = new URL(u).searchParams.get('email'); vcalls.push(e); return new Response(JSON.stringify({ result: e.startsWith('bounce') ? 'invalid' : 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (u === 'https://search.example.test/search') { scalls.push(JSON.parse(init.body)); return new Response(JSON.stringify({ results: [{ url: 'https://acme.example.com/', title: 'Acme Gym' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (u === 'https://acme.example.com/robots.txt') return new Response('', { status: 404 });
    if (u === 'https://acme.example.com/') { pageHits.push(u); return new Response(SITE, { status: 200, headers: { 'content-type': 'text/html' } }); }
    throw new Error(`unexpected outbound request in test: ${u.slice(0, 50)}`);
};
const resolve = async () => ['203.0.113.10'];
const cfg = (extra = {}) => loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MK, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: ADMIN_T, RESEND_API_KEY: 're_testkey12345', AUTH_MAIL_FROM: 'Vibe <login@mail.vibebuild.cc>', PER_IP_PER_MIN: '1000', USAGE_FLUSH_MS: '0', ...extra });
const ON = { VERIFY_ENABLED: 'true', VERIFY_EMAIL_API_BASE: 'https://verifier.example.test', VERIFY_SEARCH_API_BASE: 'https://search.example.test', VERIFY_IP_FIND_PER_HOUR: '1000', VERIFY_IP_EMAIL_PER_HOUR: '1000' };
// the "pacer" would really wait one second between requests to a host; the e2e only fetches two pages, so the default (real) pacer is fine

before(async () => {
    db = await scratchDb(); if (db.unavailable) { skip = db.unavailable; return; }
    MK = masterKey();
    const stores = createPgStores({ pool: db.pool, masterKey: MK });
    for (const a of ['app-a', 'app-b']) await stores.upsertApp({ appId: a, enabled: true });
    srvOff = await startServer(cfg(), { pool: db.pool, listenPort: 0, fetchImpl, resolve });
    srvNoKeys = await startServer(cfg(ON), { pool: db.pool, listenPort: 0, fetchImpl, resolve });
    srv = await startServer(cfg({ ...ON, VERIFY_EMAIL_API_KEY: 'email-key-fake-0001', VERIFY_SEARCH_API_KEY: 'search-key-fake-0002' }), { pool: db.pool, listenPort: 0, fetchImpl, resolve });
});
after(async () => { await srvOff?.close(); await srvNoKeys?.close(); await srv?.close(); if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); mails.length = 0; vcalls.length = 0; scalls.length = 0; pageHits.length = 0; await f(c); });
const base = (s) => `http://127.0.0.1:${s.port}`;
let ipn = 20; const ipHdr = () => ({ 'fly-client-ip': `7.7.${++ipn}.1` });
const post = (s, path, body, token, headers = {}) => fetch(`${base(s)}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...ipHdr(), ...headers }, body: JSON.stringify(body ?? {}) });
const admin = (s, path, method = 'GET', body) => fetch(`${base(s)}/admin/apps/${path}`, { method, headers: { authorization: `Bearer ${ADMIN_T}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
let en = 0;
const signIn = async (s, appId) => {
    const email = `v${++en}@example.com`;
    await post(s, `/${appId}/auth/request`, { email });
    const link = new URL(/https:\/\/\S+/.exec(mails.at(-1).text)[0]).searchParams.get('vibe_login');
    const r = await (await post(s, `/${appId}/auth/consume`, { token: link })).json();
    return r.token;
};
const signInFull = async (s, appId) => { const before = en + 1; const token = await signIn(s, appId); return { token, email: `v${before}@example.com` }; };
const ledger = async (appId) => (await db.pool.query('select kind, outcome, billable_units, est_cost_micros, verifier_calls, search_calls, address_hash, day::text as day from platform.verify_ledger where app_id = $1 order by id', [appId])).rows;

t('M-3 feature off (the default): /<app>/verify/* is an ordinary 404 (like any unknown route), is not metered, writes nothing, and contacts nothing', async () => {
    const usageBefore = (await db.pool.query('select count(*)::int n from platform.usage_daily')).rows[0].n;
    for (const app of ['app-a', 'no-such-app-xyz']) for (const op of ['email', 'find', 'report']) {
        const r = await post(srvOff, `/${app}/verify/${op}`, { address: 'a@example.com' }); assert.equal(r.status, 404, `${app} ${op}`); assert.deepEqual(await r.json(), { error: 'not_found' });
    }
    const unknownRoute = await post(srvOff, '/app-a/nothing/here', {}); assert.equal(unknownRoute.status, 404); assert.deepEqual(await unknownRoute.json(), { error: 'not_found' }, 'same answer as any other unknown route');
    await srvOff.usage.flush();
    assert.equal((await db.pool.query('select count(*)::int n from platform.usage_daily')).rows[0].n, usageBefore, 'nothing was metered');
    assert.equal(vcalls.length + scalls.length + pageHits.length, 0);
    assert.equal((await admin(srvOff, 'app-a/verify')).status, 404);
});

t('a project whose creator is not verified is refused (403) until the backend unlocks it; other projects are not affected by that unlock', async () => {
    const r = await post(srv, '/app-b/verify/email', { address: 'info@example.com' });
    assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'creator_not_verified' });
    assert.equal((await admin(srv, 'app-a/verify')).status, 200);
    assert.equal((await admin(srv, 'app-a/verify', 'POST', { unlocked: true, declared: true })).status, 200);
    assert.equal((await post(srv, '/app-b/verify/email', { address: 'info@example.com' })).status, 403, 'app-b is still locked');
    assert.equal(vcalls.length, 0);
    assert.equal((await fetch(`${base(srv)}/admin/apps/app-a/verify`, { headers: { authorization: 'Bearer nope' } })).status, 401);
});

t('no provider key configured: the routes answer unknown/unavailable with 200 and never an error', async () => {
    await admin(srvNoKeys, 'app-a/verify', 'POST', { unlocked: true, declared: true });
    const r = await post(srvNoKeys, '/app-a/verify/email', { address: 'info@example.com' });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { verdict: 'unknown', reason: 'unavailable' });
    const token = await signIn(srvNoKeys, 'app-a');
    const f = await post(srvNoKeys, '/app-a/verify/find', { business: 'Acme Gym', country: 'NZ' }, token);
    assert.equal(f.status, 200); assert.deepEqual(await f.json(), { address: null, source_url: null, verdict: 'unknown', reason: 'unavailable' });
    assert.equal(vcalls.length + scalls.length + pageHits.length, 0);
});

t('verify.email through the full stack: verdict, one provider call, one ledger row, usage rollup, no address stored anywhere', async () => {
    await admin(srv, 'app-a/verify', 'POST', { unlocked: true, declared: true });
    const before = (await ledger('app-a')).length;
    const r = await post(srv, '/app-a/verify/email', { address: 'Case@Example.com' });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { verdict: 'ok', reason: 'deliverable' });
    assert.deepEqual(vcalls, ['case@example.com']);
    const rows = await ledger('app-a'); assert.equal(rows.length, before + 1);
    const last = rows.at(-1); assert.deepEqual([last.kind, last.outcome, last.billable_units, Number(last.est_cost_micros), last.verifier_calls], ['verify_email', 'ok', 0, 3900, 1]);
    assert.match(last.address_hash, /^[0-9a-f]{64}$/);
    const dump = JSON.stringify((await db.pool.query('select * from platform.verify_ledger')).rows) + JSON.stringify((await db.pool.query('select * from platform.verify_suppressions')).rows);
    assert.equal(/case@|example\.com|acme/i.test(dump), false, 'no address, domain or business anywhere in the new tables');
    await srv.usage.flush();
    const u = (await db.pool.query("select calls, errors from platform.usage_daily where app_id = 'app-a' and kind = 'verify_email'")).rows[0]; assert.ok(u.calls >= 1);
});

t('verify.find: signed-in only, returns the address and the page it came from, metered as one billable unit (no charge), search skipped when the site is known', async () => {
    assert.equal((await post(srv, '/app-a/verify/find', { business: 'Acme Gym', country: 'NZ', website: 'https://acme.example.com' })).status, 401);
    const token = await signIn(srv, 'app-a');
    const r = await post(srv, '/app-a/verify/find', { business: 'Acme Gym', country: 'NZ', website: 'https://acme.example.com' }, token);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { address: 'info@acme.example.com', source_url: 'https://acme.example.com/', verdict: 'ok', reason: 'deliverable' });
    assert.deepEqual(vcalls, ['info@acme.example.com']); assert.equal(scalls.length, 0); assert.ok(pageHits.length >= 1);
    const last = (await ledger('app-a')).at(-1);
    assert.deepEqual([last.kind, last.outcome, last.billable_units, Number(last.est_cost_micros), last.verifier_calls, last.search_calls], ['find', 'ok', 1, 3900, 1, 0]);
    const bad = await post(srv, '/app-a/verify/find', { business: 'Acme Gym', country: 'NZ', website: 'https://127.0.0.1/' }, token);
    assert.equal((await bad.json()).reason, 'blocked_host');
});

t('quotas through the stack: a per-project override of 1 gives a 429 with a friendly sentence and Retry-After; clearing it restores the default', async () => {
    await admin(srv, 'app-b/verify', 'POST', { unlocked: true, declared: true, overrides: { freeVerificationsPerMonth: 1 } });
    assert.equal((await post(srv, '/app-b/verify/email', { address: 'one@example.com' })).status, 200);
    const r = await post(srv, '/app-b/verify/email', { address: 'two@example.com' });
    assert.equal(r.status, 429); assert.ok(Number(r.headers.get('retry-after')) > 0);
    const b = await r.json(); assert.equal(b.error, 'verify_monthly_quota'); assert.match(b.message, /free email checks/);
    const d = await (await admin(srv, 'app-b/verify')).json(); assert.equal(d.quotas.freeVerificationsPerMonth, 1); assert.equal(d.thisMonth.verifications, 1);
    await admin(srv, 'app-b/verify', 'POST', { overrides: {} });
    assert.equal((await post(srv, '/app-b/verify/email', { address: 'three@example.com' })).status, 200);
    assert.equal((await admin(srv, 'app-b/verify', 'POST', { overrides: { freeFindsPerMonth: -1 } })).status, 400);
});

t('M-2/N-1 bounce feedback: needs a sign-in, only the user\'s OWN address counts, and only that project changes (the platform list is written by the operator alone)', async () => {
    await admin(srv, 'app-b/verify', 'POST', { overrides: {} });
    const a = await signInFull(srv, 'app-a'); const b = (await signInFull(srv, 'app-b')).token;
    assert.equal((await post(srv, '/app-a/verify/email', { address: 'bounce1@example.com' })).status, 200);
    assert.equal((await post(srv, '/app-a/verify/report', { address: a.email, outcome: 'bounced' })).status, 401, 'signed out cannot report');
    await post(srv, '/app-a/verify/report', { address: 'bounce1@example.com', outcome: 'bounced' }, a.token);          // someone else's address: accepted, ignored
    assert.equal((await db.pool.query("select count(*)::int n from platform.verify_app_suppressions where app_id = 'app-a'")).rows[0].n, 0);
    assert.equal((await post(srv, '/app-a/verify/report', { address: a.email, outcome: 'unsubscribed' }, a.token)).status, 200);   // their own
    assert.equal((await db.pool.query("select count(*)::int n from platform.verify_app_suppressions where app_id = 'app-a'")).rows[0].n, 1);
    assert.equal((await db.pool.query('select count(*)::int n from platform.verify_suppressions')).rows[0].n, 0, 'no app can write the platform list');
    vcalls.length = 0;
    assert.deepEqual(await (await post(srv, '/app-a/verify/email', { address: a.email })).json(), { verdict: 'invalid', reason: 'suppressed' }); assert.equal(vcalls.length, 0);
    assert.equal((await (await post(srv, '/app-b/verify/email', { address: a.email })).json()).verdict, 'ok', 'another project is not affected');
    // the poisoning chain: another project checks the same address, reports it, and nothing changes for app-a's other users or for find
    await post(srv, '/app-b/verify/email', { address: 'info@acme.example.com' }); await post(srv, '/app-b/verify/report', { address: 'info@acme.example.com', outcome: 'bounced' }, b);
    vcalls.length = 0;
    const f = await (await post(srv, '/app-a/verify/find', { business: 'Acme Gym', country: 'NZ', website: 'acme.example.com' }, a.token)).json(); assert.equal(f.address, 'info@acme.example.com');
    // the operator list: find skips, email answers like a dead mailbox
    assert.equal((await admin(srv, 'app-a/verify/suppress', 'POST', { address: 'info@acme.example.com' })).status, 200); vcalls.length = 0;
    const g = await (await post(srv, '/app-a/verify/find', { business: 'Acme Gym', country: 'NZ', website: 'acme.example.com' }, await signIn(srv, 'app-a'))).json();
    assert.equal(g.address, null); assert.equal(vcalls.length, 0, 'the suppressed address was never sent to the verifier');
    assert.deepEqual(await (await post(srv, '/app-a/verify/email', { address: 'info@acme.example.com' })).json(), { verdict: 'invalid', reason: 'mailbox_not_found' });
    const l = await (await admin(srv, 'app-a/verify/ledger?days=7')).json(); assert.ok(l.rows.some((x) => x.kind === 'find' && x.outcome === 'ok' && x.billableUnits >= 1));
});
