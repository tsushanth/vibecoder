import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { makeBuilder } from '../helpers/supabaseStub.mjs';
import { listen, json } from '../helpers/http.mjs';
import { createDomainService, DomainConfigError, DomainInputError } from '../../services/domainService.js';
import domainsRouter from '../../routes/domains.routes.js';

// ---- fakes: database, resolver, certificate API, clock ----------------------

function makeDb(seed = {}) {
    const t = { custom_domains: [], deployments: [], ...seed };
    const handler = (q) => {
        const rows = t[q.table];
        // Honour every filter the code under test uses; an unknown one throws instead of being silently ignored.
        const NOT_FILTERS = new Set(['select', 'order', 'limit', 'range']);
        const match = (r) => q.filters.every(([m, c, v]) => {
            if (m === 'eq') return r[c] === v;
            if (m === 'neq') return r[c] !== v;
            if (m === 'in') return Array.isArray(v) && v.includes(r[c]);
            if (NOT_FILTERS.has(m)) return true;
            throw new Error(`test fake does not support the "${m}" filter`);
        });
        if (q.op === 'insert') {
            const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...q.payload };
            rows.push(row);
            return { data: row, error: null };
        }
        if (q.op === 'update') { rows.filter(match).forEach((r) => Object.assign(r, q.payload)); return { data: null, error: null }; }
        if (q.op === 'delete') { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i])) rows.splice(i, 1); return { data: null, error: null }; }
        const out = rows.filter(match).map((r) => (q.table === 'custom_domains' ? { ...r, deployments: t.deployments.find((d) => d.id === r.deployment_id) } : r));
        return { data: q.single ? (out[0] ?? null) : out, error: null };
    };
    return { t, from: (table) => makeBuilder(table, handler) };
}

const DEP = { id: 'dep-1', user_id: 'u1', subdomain: 'my-app', status: 'active' };
const ISSUED = { configured: true, status: 'Ready', certificates: [{ issued: [{ expires_at: '2099-01-01T00:00:00Z' }] }] };
const WAITING = { configured: false, status: 'Awaiting configuration', certificates: [] };

function makeFly(cert = ISSUED, { failWith = null } = {}) {
    const calls = [];
    const fetchFn = async (url, opts = {}) => {
        const path = url.replace('https://api.machines.dev/v1', '');
        calls.push({ method: opts.method || 'GET', path });
        if (failWith) return { ok: false, status: failWith, text: async () => 'upstream trouble' };
        return { ok: true, status: 200, text: async () => JSON.stringify((opts.method || 'GET') === 'GET' ? cert : {}) };
    };
    return { calls, fetchFn };
}

function makeDns({ cname = [], a = [], aaaa = [], txt = [], ns = ['ns1.provider.example'], endings = true } = {}) {
    const fail = (code) => Object.assign(new Error(code), { code });
    return {
        resolveCname: async () => { if (!cname.length) throw fail('ENODATA'); return cname; },
        resolve4: async () => { if (!a.length) throw fail('ENODATA'); return a; },
        resolve6: async () => { if (!aaaa.length) throw fail('ENODATA'); return aaaa; },
        resolveTxt: async () => { if (!txt.length) throw fail('ENOTFOUND'); return txt; },
        resolveNs: async (name) => {
            if (!name.includes('.')) { if (!endings) throw fail('ENOTFOUND'); return ['a.root-servers.example']; }
            if (!ns.length) throw fail('ENOTFOUND');
            return ns;
        },
    };
}

const T0 = Date.parse('2026-12-01T10:00:00Z');
function setup({ flag = '1', dns = makeDns(), fly = makeFly(), seed, env = {}, onEvent = null, onDomainChange = null } = {}) {
    const db = makeDb(seed || { deployments: [{ ...DEP }] });
    const clock = { t: T0 };
    const service = createDomainService({
        supabase: db, dns, fetchFn: fly.fetchFn, now: () => clock.t, onEvent, onDomainChange,
        env: { FLY_API_TOKEN: 'FlyV1 fm2_test', CUSTOM_DOMAINS_V2: flag, ...env },
    });
    return { db, fly, clock, ...service };
}
const row = (over = {}) => ({
    id: 'row-1', deployment_id: 'dep-1', user_id: 'u1', domain: 'www.shop.example', verification_token: 'vibe-verify-abc',
    verification_status: 'pending', created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(), last_checked_at: null, ssl_certificate_id: null, ...over,
});
const withRow = (over) => ({ deployments: [{ ...DEP }], custom_domains: [row(over)] });

// The fake itself: a fake that ignores a filter hides bugs in the filter (a mutated list used to survive).
test('fake db honours in, neq and eq, and refuses filters it cannot evaluate', async () => {
    const db = makeDb({ custom_domains: [{ id: 1, s: 'a' }, { id: 2, s: 'b' }, { id: 3, s: 'c' }] });
    const ids = async (f) => (await f(db.from('custom_domains').select('*'))).data.map((r) => r.id);
    assert.deepEqual(await ids((b) => b.in('s', ['a', 'c'])), [1, 3]);
    assert.deepEqual(await ids((b) => b.neq('s', 'b')), [1, 3]);
    assert.deepEqual(await ids((b) => b.in('s', ['a', 'c']).neq('s', 'a')), [3]);
    assert.deepEqual(await ids((b) => b.in('s', [])), []);
    await assert.rejects(async () => ids((b) => b.gt('id', 1)), /does not support/);
});

// ---- flag off keeps today's behaviour exactly -------------------------------

test('flag off: add has no guide or state, verify has no state, reconcile does nothing', async () => {
    const s = setup({ flag: '', seed: undefined });
    const added = await s.addDomain('dep-1', 'u1', 'www.shop.example');
    assert.equal(added.guide, undefined);
    assert.equal(added.state, undefined);
    const v = await s.verifyDomain('dep-1', 'u1');
    assert.equal(v.status, 'pending');
    assert.equal(v.state, undefined);
    assert.equal(v.cnameFound, false);
    assert.deepEqual(await s.reconcileDomains(), { checked: 0, activated: 0, failed: 0, removed: 0, errors: 0 });
});

test('flag off: DNS with only the ownership TXT still requests a certificate, as before', async () => {
    const s = setup({ flag: '', dns: makeDns({ txt: [['vibe-verify-abc']] }), fly: makeFly(WAITING) });
    await s.addDomain('dep-1', 'u1', 'www.shop.example');
    const token = s.db.t.custom_domains[0].verification_token;
    const s2 = setup({ flag: '', dns: makeDns({ txt: [[token]] }), fly: makeFly(WAITING), seed: { deployments: [{ ...DEP }], custom_domains: [row({ verification_token: token })] } });
    const out = await s2.verifyDomain('dep-1', 'u1');
    assert.equal(out.status, 'ssl_provisioning');
    assert.ok(s2.fly.calls.length > 0);
});

// ---- add --------------------------------------------------------------------

test('add (flag on): returns the guide, the state and early warnings', async () => {
    const s = setup({ dns: makeDns({ ns: [] }) });
    const out = await s.addDomain('dep-1', 'u1', 'www.shop.example');
    assert.equal(out.state, 'pending_dns');
    assert.equal(out.guide.recommended[0].type, 'CNAME');
    assert.equal(out.guide.recommended[0].host, 'www');
    assert.deepEqual(out.warnings.map((w) => w.code), ['domain_not_registered']);
    assert.equal(s.db.t.custom_domains.length, 1);
});

test('add (flag on): an ending that does not exist is refused before a row is created', async () => {
    const s = setup({ dns: makeDns({ endings: false }) });
    await assert.rejects(() => s.addDomain('dep-1', 'u1', 'www.ekdddhsusjs'), (e) => e instanceof DomainInputError && e.code === 'UNKNOWN_ENDING');
    assert.equal(s.db.t.custom_domains.length, 0);
});

test('add (flag on): a resolver failure never blocks the creator', async () => {
    const dns = { ...makeDns(), resolveNs: async () => { throw Object.assign(new Error('x'), { code: 'ETIMEOUT' }); } };
    const s = setup({ dns });
    const out = await s.addDomain('dep-1', 'u1', 'www.shop.example');
    assert.equal(out.state, 'pending_dns');
    assert.deepEqual(out.warnings, []);
});

// ---- verify -----------------------------------------------------------------

test('verify: nothing in DNS -> pending_dns with the exact record to add; the certificate service is not called', async () => {
    const s = setup({ seed: withRow() });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.status, 'pending');
    assert.equal(out.state, 'pending_dns');
    assert.equal(out.reason, 'no_record');
    assert.match(out.message, /CNAME record named "www" pointing to my-app\.vibebuild\.cc/);
    assert.equal(out.retryable, true);
    assert.equal(out.nextCheckInMs, 60_000);
    assert.equal(out.cnameExpected, 'my-app.vibebuild.cc'); // fields older clients read
    assert.equal(s.fly.calls.length, 0);
    assert.ok(s.db.t.custom_domains[0].last_checked_at);
});

test('verify: ownership TXT alone no longer starts certificate issuance or claims progress', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ txt: [['vibe-verify-abc']] }) });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'pending_dns');
    assert.equal(out.reason, 'only_txt');
    assert.equal(s.fly.calls.length, 0);
});

test('verify: DNS right, certificate not ready -> waiting_certificate', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fly: makeFly(WAITING) });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.status, 'ssl_provisioning');
    assert.equal(out.state, 'waiting_certificate');
    assert.equal(out.reason, 'certificate_pending');
    assert.equal(s.db.t.custom_domains[0].verification_status, 'ssl_provisioning');
});

test('verify: certificate issued -> live, stored active, announced once to the proxy', async () => {
    const announced = [];
    const db = makeDb(withRow());
    const svc = createDomainService({ supabase: db, dns: makeDns({ a: ['66.241.125.51'], txt: [['vibe-verify-abc']] }), fetchFn: makeFly().fetchFn, now: () => T0,
        env: { FLY_API_TOKEN: 'FlyV1 x', CUSTOM_DOMAINS_V2: '1' }, onDomainChange: async (e) => { announced.push(e); } });
    const out = await svc.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'live');
    assert.equal(out.nextCheckInMs, null);
    assert.equal(db.t.custom_domains[0].verification_status, 'active');
    assert.deepEqual(announced, [{ subdomain: 'my-app', domain: 'www.shop.example' }]);
});

test('verify: Cloudflare-proxied record is named as the reason', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ a: ['104.21.5.9'] }) });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.reason, 'cloudflare_proxied');
    assert.match(out.message, /orange cloud/);
    assert.equal(s.fly.calls.length, 0);
});

test('verify: the certificate service failing is not an error for the creator and is retried', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fly: makeFly(ISSUED, { failWith: 503 }) });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'waiting_certificate');
    assert.equal(out.reason, 'provider_unavailable');
    assert.ok(!/upstream trouble/.test(JSON.stringify(out)), 'the provider text is not passed on');
});

test('verify: missing certificate configuration still surfaces as DomainConfigError', async () => {
    const db = makeDb(withRow());
    const svc = createDomainService({ supabase: db, dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fetchFn: makeFly().fetchFn, now: () => T0, env: { CUSTOM_DOMAINS_V2: '1' } });
    await assert.rejects(() => svc.verifyDomain('dep-1', 'u1'), DomainConfigError);
});

test('verify: rate limit and provider validation errors are shown; a day of refusals becomes failed', async () => {
    const limited = { ...WAITING, rate_limited_until: new Date(T0 + 3600_000).toISOString() };
    let s = setup({ seed: withRow(), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fly: makeFly(limited) });
    assert.equal((await s.verifyDomain('dep-1', 'u1')).reason, 'certificate_rate_limited');

    const refused = { ...WAITING, validation_errors: [{ code: 'x', message: 'CAA record forbids issuance' }] };
    s = setup({ seed: withRow(), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fly: makeFly(refused) });
    let out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.reason, 'certificate_retrying');
    assert.match(out.message, /CAA record forbids issuance/);
    s.clock.t += 25 * 3600_000;
    out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'failed');
    assert.equal(out.reason, 'certificate_failed');
});

test('verify: DNS never seen for a week -> failed, and a later correct record still goes live', async () => {
    const s = setup({ seed: withRow({ created_at: new Date(T0 - 8 * 86400_000).toISOString() }) });
    let out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'failed');
    assert.equal(out.reason, 'dns_never_seen');
    assert.equal(s.db.t.custom_domains[0].verification_status, 'failed');
    // the creator fixes DNS and presses Check again
    const s2 = setup({ seed: withRow({ verification_status: 'failed', created_at: new Date(T0 - 8 * 86400_000).toISOString() }), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }) });
    out = await s2.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'live');
});

test('verify: a resolver outage does not push a domain to failed', async () => {
    const dns = { ...makeDns(), resolveCname: async () => { throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); },
        resolve4: async () => { throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); }, resolve6: async () => { throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); } };
    const s = setup({ seed: withRow({ created_at: new Date(T0 - 8 * 86400_000).toISOString() }), dns });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.status, 'pending');
    assert.equal(out.problems[0].code, 'dns_unreachable');
});

// ---- self-check -------------------------------------------------------------

test('selfCheck: says what is wrong, includes the guide, and changes nothing', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ cname: ['parked.registrar.example'] }) });
    const before = JSON.stringify(s.db.t.custom_domains);
    const out = await s.selfCheck('dep-1', 'u1');
    assert.equal(out.problems[0].code, 'cname_wrong_target');
    assert.match(out.summary, /parked\.registrar\.example/);
    assert.equal(out.guide.recommended[0].value, 'my-app.vibebuild.cc');
    assert.equal(out.dns.pointsHere, false);
    assert.equal(JSON.stringify(s.db.t.custom_domains), before);
    assert.equal(s.fly.calls.length, 0);
});

test('selfCheck: only the owner can use it', async () => {
    const s = setup({ seed: withRow() });
    await assert.rejects(() => s.selfCheck('dep-1', 'someone-else'), /not found/i);
});

// ---- status -----------------------------------------------------------------

test('status (flag on) adds state, guide and the next check time; (flag off) does not', async () => {
    const on = await setup({ seed: withRow() }).getDomainStatus('dep-1', 'u1');
    assert.equal(on.state, 'pending_dns');
    assert.equal(on.guide.kind, 'subdomain');
    assert.equal(on.nextCheckInMs, 60_000);
    const off = await setup({ flag: '', seed: withRow() }).getDomainStatus('dep-1', 'u1');
    assert.equal(off.state, undefined);
    assert.equal(off.guide, undefined);
});

// ---- reconcile: retries with backoff and dead-attempt cleanup ----------------

test('reconcile: only domains that are due are checked, on the backoff schedule', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fly: makeFly(WAITING) });
    s.clock.t += 30_000; // added 30 s ago, never checked: not due (a minute)
    assert.equal((await s.reconcileDomains()).checked, 0);
    s.clock.t += 60_000;
    assert.equal((await s.reconcileDomains()).checked, 1); // now 90 s old: due
    assert.equal((await s.reconcileDomains()).checked, 0); // just checked
    s.clock.t += 3 * 60_000; // age ~4.5 min, still in the 1-minute band
    assert.equal((await s.reconcileDomains()).checked, 1);
    s.clock.t += 20 * 60_000; // age ~25 min: five-minute band; 20 min since the last check
    assert.equal((await s.reconcileDomains()).checked, 1);
    s.clock.t += 2 * 60_000; // only 2 min since the last check, band is 5
    assert.equal((await s.reconcileDomains()).checked, 0);
});

test('reconcile: a domain whose DNS and certificate come good goes live without the creator doing anything', async () => {
    const s = setup({ seed: withRow({ verification_status: 'ssl_provisioning' }), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }) });
    s.clock.t += 2 * 60_000;
    const out = await s.reconcileDomains();
    assert.equal(out.activated, 1);
    assert.equal(s.db.t.custom_domains[0].verification_status, 'active');
});

test('reconcile: a dead attempt is released after three weeks, with its certificate when it had one', async () => {
    const old = new Date(T0 - 22 * 86400_000).toISOString();
    const s = setup({ seed: { deployments: [{ ...DEP }, { ...DEP, id: 'dep-2', subdomain: 'other' }],
        custom_domains: [row({ created_at: old }), row({ id: 'row-2', deployment_id: 'dep-2', domain: 'www.other.example', created_at: old, ssl_certificate_id: 'www.other.example', verification_status: 'failed' })] } });
    const out = await s.reconcileDomains();
    assert.equal(out.removed, 2);
    assert.equal(s.db.t.custom_domains.length, 0);
    assert.ok(s.fly.calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/certificates/www.other.example')));
});

test('reconcile: a failed domain younger than three weeks waits for the creator and costs no provider calls', async () => {
    const s = setup({ seed: withRow({ verification_status: 'failed', created_at: new Date(T0 - 10 * 86400_000).toISOString() }), dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }) });
    const out = await s.reconcileDomains();
    assert.equal(out.checked, 0);
    assert.equal(s.fly.calls.length, 0);
});

test('reconcile: live domains are never touched', async () => {
    const s = setup({ seed: withRow({ verification_status: 'active', created_at: new Date(T0 - 40 * 86400_000).toISOString() }) });
    const out = await s.reconcileDomains();
    assert.deepEqual(out, { checked: 0, activated: 0, failed: 0, removed: 0, errors: 0 });
    assert.equal(s.db.t.custom_domains.length, 1);
});

test('reconcile: without certificate configuration it stops quietly instead of throwing every minute', async () => {
    const db = makeDb({ deployments: [{ ...DEP }], custom_domains: [row()] });
    const svc = createDomainService({ supabase: db, dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), fetchFn: makeFly().fetchFn, now: () => T0 + 120_000, env: { CUSTOM_DOMAINS_V2: '1' } });
    const out = await svc.reconcileDomains();
    assert.equal(out.activated, 0);
    assert.equal(db.t.custom_domains[0].verification_status, 'pending');
});

// ---- routes -----------------------------------------------------------------

test('route /check is hidden while the flag is off and needs a user once on', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/domains', domainsRouter);
    const srv = await listen(app);
    try {
        delete process.env.CUSTOM_DOMAINS_V2;
        let r = await fetch(`${srv.base}/api/domains/dep-1/check?userId=u1`);
        assert.equal(r.status, 404);
        process.env.CUSTOM_DOMAINS_V2 = '1';
        r = await fetch(`${srv.base}/api/domains/dep-1/check`);
        assert.equal(r.status, 400);
        assert.match((await json(r)).error, /userId/);
    } finally {
        delete process.env.CUSTOM_DOMAINS_V2;
        await srv.close();
    }
});

test('verify: pointing here without the ownership TXT asks for it and never touches the certificate service', async () => {
    const s = setup({ seed: withRow(), dns: makeDns({ cname: ['my-app.vibebuild.cc'] }), fly: makeFly(ISSUED) });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'pending_dns');
    assert.equal(out.reason, 'ownership_txt_missing');
    assert.match(out.message, /_vibebuilder\.www\.shop\.example/);
    assert.equal(s.fly.calls.length, 0);
    assert.equal(s.db.t.custom_domains[0].verification_status, 'pending');
});

test('verify: a root domain on our A record also needs the TXT before any certificate', async () => {
    const s = setup({ seed: withRow({ domain: 'shop.example' }), dns: makeDns({ a: ['66.241.125.51'] }) });
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.reason, 'ownership_txt_missing');
    assert.equal(s.fly.calls.length, 0);
});

// ---- cleanup, cap, measurement ----------------------------------------------------------------

test('release: unpublish, delete and account deletion remove the certificate, the row and the proxy entry', async () => {
    const changes = [];
    const s = setup({
        seed: { deployments: [{ ...DEP, project_id: 'p1' }], custom_domains: [row({ verification_status: 'active', ssl_certificate_id: 'www.shop.example' })] },
        onDomainChange: async (e) => { changes.push(e); },
    });
    const out = await s.releaseDomainsForProjects(['p1']);
    assert.deepEqual(out, { released: 1, failed: 0 });
    assert.equal(s.db.t.custom_domains.length, 0);
    assert.deepEqual(s.fly.calls.map((c) => `${c.method} ${c.path}`), ['DELETE /apps/vibecoder-deploy/certificates/www.shop.example']);
    assert.deepEqual(changes, [{ subdomain: 'my-app', domain: null }]);
});

test('release: a project with no domain, other projects, and a failing certificate service never throw or touch other rows', async () => {
    const s = setup({
        seed: { deployments: [{ ...DEP, project_id: 'p1' }, { id: 'dep-2', user_id: 'u1', subdomain: 'other', status: 'active', project_id: 'p2' }],
            custom_domains: [row({ ssl_certificate_id: 'www.shop.example' }), row({ id: 'row-2', deployment_id: 'dep-2', domain: 'www.other.example' })] },
        fly: makeFly(ISSUED, { failWith: 503 }),
    });
    assert.deepEqual(await s.releaseDomainsForProjects([]), { released: 0, failed: 0 });
    assert.deepEqual(await s.releaseDomainsForProjects(['nope']), { released: 0, failed: 0 });
    const out = await s.releaseDomainsForProjects(['p1']);
    assert.equal(out.released, 1); assert.equal(out.failed, 1);
    assert.deepEqual(s.db.t.custom_domains.map((r) => r.id), ['row-2']);
});

test('map: a domain whose app is no longer published is not served', async () => {
    const s = setup({
        seed: { deployments: [{ ...DEP }, { id: 'dep-2', user_id: 'u1', subdomain: 'gone', status: 'deleted' }],
            custom_domains: [row({ verification_status: 'active' }), row({ id: 'row-2', deployment_id: 'dep-2', domain: 'www.gone.example', verification_status: 'active' })] },
    });
    assert.deepEqual(await s.getActiveDomainMap(), [{ domain: 'www.shop.example', subdomain: 'my-app' }]);
});

test('cap: an account holds at most three domains, with a plain sentence', async () => {
    const s = setup({
        seed: { deployments: [{ ...DEP }], custom_domains: ['a', 'b', 'c'].map((x, i) => row({ id: `r${i}`, deployment_id: `d${i}`, domain: `www.${x}.example` })) },
    });
    await assert.rejects(() => s.addDomain('dep-1', 'u1', 'www.d.example'), (e) => e instanceof DomainInputError && e.code === 'DOMAIN_LIMIT' && /up to 3 custom domains/.test(e.message));
});

test('measure: domain_added and domain_verified are reported once each, with names only', async () => {
    const events = [];
    const s = setup({ dns: makeDns({ cname: ['my-app.vibebuild.cc'], txt: [['vibe-verify-abc']] }), onEvent: (e) => events.push(e) });
    const added = await s.addDomain('dep-1', 'u1', 'www.shop.example');
    assert.deepEqual(events, [{ name: 'domain_added', userId: 'u1' }]);
    s.db.t.custom_domains[0].verification_token = 'vibe-verify-abc';
    const out = await s.verifyDomain('dep-1', 'u1');
    assert.equal(out.state, 'live');
    await s.verifyDomain('dep-1', 'u1');
    assert.deepEqual(events.map((e) => e.name), ['domain_added', 'domain_verified']);
    assert.ok(added.domain);
});
