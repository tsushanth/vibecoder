// LAUNCH GATE (vibe.verify, feature ON): two tenants on the real proxy over a scratch Postgres, with fake providers and fake websites behind the
// injected fetch. The matrix in cross-tenant.test.mjs runs with the feature off (production default); these cells guard tenant isolation once it is on.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPlatform } from '../harness.mjs';

const ADMIN_T = 'admin-' + 'z'.repeat(40);
let P, skip; const outbound = { verify: [], search: [], pages: [] };
const SITE = { 'https://victim-biz.example.com/robots.txt': '', 'https://victim-biz.example.com/': '<a href="mailto:info@victim-biz.example.com">mail</a>', 'https://attacker-biz.example.com/robots.txt': '', 'https://attacker-biz.example.com/': '<a href="mailto:hello@attacker-biz.example.com">mail</a>' };
const fetchHook = async (u, init) => {
    if (u.startsWith('https://verifier.example.test/')) { outbound.verify.push(new URL(u).searchParams.get('email')); return new Response(JSON.stringify({ result: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (u === 'https://search.example.test/search') { outbound.search.push(JSON.parse(init.body)); return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (Object.hasOwn(SITE, u)) { outbound.pages.push(u); return u.endsWith('robots.txt') ? new Response('', { status: 404 }) : new Response(SITE[u], { status: 200, headers: { 'content-type': 'text/html' } }); }
    return null;
};
let ATT, VIC, LOCKED;
before(async () => {
    P = await startPlatform({ env: { PROXY_ADMIN_TOKEN: ADMIN_T, VERIFY_ENABLED: 'true', VERIFY_EMAIL_API_BASE: 'https://verifier.example.test', VERIFY_SEARCH_API_BASE: 'https://search.example.test', VERIFY_EMAIL_API_KEY: 'fake-email-key-0001', VERIFY_SEARCH_API_KEY: 'fake-search-key-0002', VERIFY_IP_FIND_PER_HOUR: '1000', VERIFY_IP_EMAIL_PER_HOUR: '1000', VERIFY_IP_GLOBAL_PER_HOUR: '100000', VERIFY_USER_FIND_PER_HOUR: '1000' }, fetchHook });
    if (P.unavailable) { skip = P.unavailable; return; }
    for (const a of ['gate-att', 'gate-vic', 'gate-locked']) await P.stores.upsertApp({ appId: a, enabled: true });
    const set = (app, body) => P.call(`/admin/apps/${app}/verify`, { body, headers: { authorization: `Bearer ${ADMIN_T}` } });
    assert.equal((await set('gate-att', { declared: true, unlocked: true })).status, 200); assert.equal((await set('gate-vic', { declared: true, unlocked: true })).status, 200);
    ATT = { app: 'gate-att', ...(await P.signIn('gate-att', 'att-user@example.com')) }; VIC = { app: 'gate-vic', ...(await P.signIn('gate-vic', 'vic-user@example.com')) }; LOCKED = { app: 'gate-locked', ...(await P.signIn('gate-locked', 'locked-user@example.com')) };
});
after(async () => { if (P && !P.unavailable) await P.stop(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); outbound.verify.length = outbound.search.length = outbound.pages.length = 0; await f(c); });
const FIND = (website) => ({ business: 'Biz', country: 'NZ', website });
const leak = (r, ...canaries) => canaries.filter((x) => r.text.includes(x));

t('a session token from another tenant is refused on every verify route (401) and nothing is looked up', async () => {
    for (const [path, body] of [['/gate-vic/verify/find', FIND('victim-biz.example.com')], ['/gate-vic/verify/email', { address: 'info@victim-biz.example.com' }], ['/gate-vic/verify/report', { address: 'info@victim-biz.example.com', outcome: 'bounced' }]]) {
        const r = await P.call(path, { token: ATT.token, body }); assert.equal(r.status, 401, path); assert.deepEqual(r.json, { error: 'unauthorized' });
    }
    for (const bad of ['x.y.z', 'Bearer', '']) assert.equal((await P.call('/gate-vic/verify/find', { token: bad || undefined, body: FIND('victim-biz.example.com') })).status, 401);
    assert.equal(outbound.verify.length + outbound.search.length + outbound.pages.length, 0);
});

t('a project that was never unlocked answers 403 to everyone, even when another tenant is unlocked; unlocking is only through the admin token', async () => {
    for (const [path, body, token] of [['/gate-locked/verify/email', { address: 'a@example.com' }, undefined], ['/gate-locked/verify/find', FIND('victim-biz.example.com'), LOCKED.token], ['/gate-locked/verify/report', { address: 'a@example.com', outcome: 'bounced' }, LOCKED.token]]) {
        const r = await P.call(path, { token, body }); assert.equal(r.status, 403, path); assert.deepEqual(r.json, { error: 'creator_not_verified' });
    }
    for (const token of [ATT.token, LOCKED.token, 'x']) assert.equal((await P.call('/admin/apps/gate-locked/verify', { token, body: { unlocked: true } })).status, 401);
    assert.equal(outbound.verify.length, 0);
});

t('verify and find are scoped to the caller\'s own project: results carry no other tenant\'s data, and each project has its own counters and ledger', async () => {
    const v = await P.call('/gate-vic/verify/find', { token: VIC.token, body: FIND('victim-biz.example.com') });
    assert.equal(v.status, 200); assert.equal(v.json.address, 'info@victim-biz.example.com');
    const a = await P.call('/gate-att/verify/find', { token: ATT.token, body: FIND('attacker-biz.example.com') });
    assert.equal(a.status, 200); assert.equal(a.json.address, 'hello@attacker-biz.example.com');
    assert.deepEqual(leak(a, 'victim-biz', 'vic-user', 'gate-vic'), []); assert.deepEqual(leak(v, 'attacker-biz', 'att-user', 'gate-att'), []);
    const rows = (await P.db.pool.query("select app_id, count(*)::int n, sum(billable_units)::int b from platform.verify_ledger group by app_id order by 1")).rows;
    assert.deepEqual(rows.filter((r) => r.app_id !== 'gate-locked').map((r) => [r.app_id, r.b]), [['gate-att', 1], ['gate-vic', 1]]);
    const dump = JSON.stringify((await P.db.pool.query('select * from platform.verify_ledger')).rows);
    assert.deepEqual(leak({ text: dump }, 'victim-biz', 'attacker-biz', '@example.com'), [], 'the ledger holds no address or domain');
});

t('one project using up its monthly quota does not touch another project', async () => {
    const set = (app, body) => P.call(`/admin/apps/${app}/verify`, { body, headers: { authorization: `Bearer ${ADMIN_T}` } });
    await set('gate-att', { overrides: { freeVerificationsPerMonth: 1 } });
    assert.equal((await P.call('/gate-att/verify/email', { body: { address: 'q1@example.com' } })).status, 200);
    assert.equal((await P.call('/gate-att/verify/email', { body: { address: 'q2@example.com' } })).status, 429);
    assert.equal((await P.call('/gate-vic/verify/email', { body: { address: 'q3@example.com' } })).status, 200);
    await set('gate-att', { overrides: {} });
});

t('M-2/N-1: an end user cannot suppress anyone else\'s address by check-then-report (only their own), and no app can write the platform list', async () => {
    const victimAddr = 'info@victim-biz.example.com';
    await P.call('/gate-att/verify/email', { body: { address: victimAddr } });                       // the attacker "checks" the victim's address so it has a ledger row
    const rep = await P.call('/gate-att/verify/report', { token: ATT.token, body: { address: victimAddr, outcome: 'bounced' } });
    assert.equal(rep.status, 200);
    assert.equal((await P.db.pool.query('select count(*)::int n from platform.verify_suppressions')).rows[0].n, 0, 'the platform list is untouched');
    assert.equal((await P.db.pool.query("select count(*)::int n from platform.verify_app_suppressions where app_id = 'gate-att'")).rows[0].n, 0, 'not even the attacker project suppresses it');
    assert.deepEqual((await P.call('/gate-att/verify/email', { body: { address: victimAddr } })).json, { verdict: 'ok', reason: 'deliverable' });
    const vic = await P.call('/gate-vic/verify/email', { body: { address: victimAddr } }); assert.deepEqual(vic.json, { verdict: 'ok', reason: 'deliverable' });
    const f = await P.call('/gate-vic/verify/find', { token: VIC.token, body: FIND('victim-biz.example.com') }); assert.equal(f.json.address, victimAddr);
    // a user's own address does work, for their own project only
    assert.equal((await P.call('/gate-att/verify/report', { token: ATT.token, body: { address: 'att-user@example.com', outcome: 'unsubscribed' } })).status, 200);
    assert.deepEqual((await P.call('/gate-att/verify/email', { body: { address: 'att-user@example.com' } })).json, { verdict: 'invalid', reason: 'suppressed' });
    assert.deepEqual((await P.call('/gate-vic/verify/email', { body: { address: 'att-user@example.com' } })).json, { verdict: 'ok', reason: 'deliverable' });
    assert.equal((await P.call('/gate-vic/verify/report', { body: { address: victimAddr, outcome: 'bounced' } })).status, 401);
});

t('the verify admin routes accept only the admin token (every other credential is 401) and never return an address or a key', async () => {
    for (const path of ['/admin/apps/gate-vic/verify', '/admin/apps/gate-vic/verify/ledger?days=1']) for (const token of [ATT.token, VIC.token, undefined, 'x']) assert.equal((await P.call(path, { method: 'GET', body: undefined, token })).status, 401, `${path} ${token}`);
    const ok = await P.call('/admin/apps/gate-vic/verify', { method: 'GET', body: undefined, headers: { authorization: `Bearer ${ADMIN_T}` } });
    assert.equal(ok.status, 200); assert.deepEqual(leak(ok, 'victim-biz', 'fake-email-key', 'fake-search-key', 'info@'), []);
});
