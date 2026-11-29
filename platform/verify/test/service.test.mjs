import './no-network.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifyService, ipKey } from '../service.js';
import { createCrawler, createHostPacer } from '../crawler.js';
import { createSpendGuard, SPEND_KEY } from '../spend.js';
import { loadVerifyConfig } from '../config.js';
import { hashAddress } from '../address.js';
import { MK, memoryStore, fakeClock, fakeAppStore, fakeVerifyStore, fakeVerifier, fakeSearcher, fakeFetch, publicResolve, html, ProviderError } from './fakes.mjs';

function mk({ env = {}, verifier = fakeVerifier(), searcher = fakeSearcher(() => []), pages = {}, store = fakeVerifyStore(), apps, noVerifier = false, noSearcher = false, fetchOverride = null } = {}) {
    const clock = fakeClock(); const limiterStore = memoryStore({ now: clock.now });
    const cfg = loadVerifyConfig({ VERIFY_ENABLED: 'true', ...env });
    const fetchImpl = fetchOverride || fakeFetch({ 'https://acme.example.com/robots.txt': { status: 404 }, ...pages });
    const crawler = createCrawler({ fetchImpl, resolve: publicResolve, pacer: createHostPacer({ sleep: async () => {} }), timeoutMs: cfg.fetchTimeoutMs });
    const spend = createSpendGuard({ getConfig: () => cfg, limiterStore, now: clock.now });
    const logs = [];
    const svc = createVerifyService({ getConfig: () => cfg, verifier: noVerifier ? null : verifier, searcher: noSearcher ? null : searcher, crawler, resolve: publicResolve, store, limiterStore, appStore: fakeAppStore(apps), masterKey: MK, spend, now: clock.now, log: (m) => logs.push(m) });
    return { svc, store, clock, limiterStore, verifier, searcher, fetchImpl, spend, logs, cfg };
}
const U1 = '11111111-1111-4111-8111-111111111111';
const email = (t, extra = {}) => t.svc.email({ appId: 'app-a', ip: '1.2.3.4', address: 'info@example.com', ...extra });
const FIND = { business: 'Acme Gym', country: 'NZ', website: 'https://acme.example.com' };
const find = (t, extra = {}) => t.svc.find({ appId: 'app-a', userId: U1, ip: '1.2.3.4', input: FIND, ...extra });
const withSite = (inner = 'info@acme.example.com') => ({ 'https://acme.example.com/': { body: html(inner) } });
const monthKey = (t, kind, app = 'app-a') => `verify:qm:${app}:${new Date(t.clock.now()).toISOString().slice(0, 7)}:${kind}`;

test('gate: unknown app 404, disabled app, and a project whose creator is not verified gets nothing (and no provider is touched)', async () => {
    const t = mk({ store: fakeVerifyStore({ unlocked: ['app-b'] }) });
    assert.deepEqual(await t.svc.email({ appId: 'nope', address: 'info@example.com' }), { ok: false, reason: 'unknown_app' });
    assert.deepEqual(await t.svc.email({ appId: 'BAD ID', address: 'info@example.com' }), { ok: false, reason: 'unknown_app' });
    assert.equal((await t.svc.email({ appId: 'app-off', address: 'info@example.com' })).reason, 'app_disabled');
    assert.equal((await email(t)).reason, 'creator_not_verified');                       // app-a has no settings row: locked
    t.store.settings.set('app-a', { unlocked: false, overrides: {} });
    assert.equal((await email(t)).reason, 'creator_not_verified');
    assert.equal((await find(t)).reason, 'creator_not_verified');
    assert.equal(t.verifier.calls.length, 0); assert.equal(t.store.ledger.length, 0);
    t.store.settings.set('app-a', { unlocked: true, overrides: {} });
    assert.equal((await email(t)).ok, true);                                              // unlocking is all it takes
});

test('gate: a store failure is answered "unknown/unavailable" (fail open, 200), never a crash, never a free provider call', async () => {
    const t = mk(); t.store.failing = true;
    assert.deepEqual(await email(t), { ok: true, body: { verdict: 'unknown', reason: 'unavailable' } });
    assert.deepEqual((await find(t)).body, { address: null, source_url: null, verdict: 'unknown', reason: 'unavailable' });
    assert.equal(t.verifier.calls.length, 0);
});

test('email: ok verdict, one verifier call, one ledger row with project, kind, outcome, cost estimate and day, and no address in it', async () => {
    const t = mk();
    const r = await email(t, { address: 'Info@Example.com ' });
    assert.deepEqual(r, { ok: true, body: { verdict: 'ok', reason: 'deliverable' } });
    assert.deepEqual(t.verifier.calls, ['info@example.com']);
    assert.equal(t.store.ledger.length, 1);
    const row = t.store.ledger[0];
    assert.deepEqual({ ...row, addressHash: typeof row.addressHash }, { day: '2026-11-29', appId: 'app-a', kind: 'verify_email', outcome: 'ok', billableUnits: 0, estCostMicros: 3900, verifierCalls: 1, searchCalls: 0, addressHash: 'string' });
    assert.equal(row.addressHash, hashAddress(MK, 'info@example.com'));
    assert.equal(JSON.stringify(t.store.ledger).includes('example.com'), false);
    assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 1);
    assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 3900);            // booked
});

test('email: the four verdicts, from the verifier\'s own results', async () => {
    const v = fakeVerifier({ 'a@example.com': 'ok', 'b@example.com': 'catch_all', 'c@example.com': 'invalid', 'd@example.com': 'unknown', 'e@example.com': 'disposable', 'f@example.com': 'error' });
    const t = mk({ verifier: v });
    const got = {}; for (const l of 'abcdef') got[l] = (await email(t, { address: `${l}@example.com`, ip: `9.9.9.${l.charCodeAt(0)}` })).body;
    assert.deepEqual(got, { a: { verdict: 'ok', reason: 'deliverable' }, b: { verdict: 'risky', reason: 'catch_all' }, c: { verdict: 'invalid', reason: 'mailbox_not_found' }, d: { verdict: 'unknown', reason: 'could_not_confirm' }, e: { verdict: 'risky', reason: 'disposable' }, f: { verdict: 'unknown', reason: 'provider_error' } });
    assert.deepEqual(t.store.ledger.map((r) => r.outcome), ['ok', 'risky', 'invalid', 'unknown', 'risky', 'unknown']);
});

test('email: bad syntax is answered locally for free: no provider call, no quota, no ledger row', async () => {
    const t = mk();
    for (const a of ['', 'nope', 'a@b', null, 5, 'a b@x.co']) assert.deepEqual((await email(t, { address: a })).body, { verdict: 'invalid', reason: 'bad_syntax' });
    assert.equal(t.verifier.calls.length, 0); assert.equal(t.store.ledger.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0);
});

test('email: no key configured answers unknown/unavailable (200, never an error), costs nothing and uses no quota', async () => {
    const t = mk({ noVerifier: true });
    assert.deepEqual(await email(t), { ok: true, body: { verdict: 'unknown', reason: 'unavailable' } });
    assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0); assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 0);
    assert.deepEqual(t.store.ledger.map((r) => [r.kind, r.outcome, r.estCostMicros]), [['verify_email', 'unavailable', 0]]);
});

test('email: a provider failure fails open to unknown; only a failure that certainly did no work gives the unit and the booking back; a timeout stays booked', async () => {
    for (const [code, reason, refunded] of [['http_5xx', 'provider_error', true], ['rate_limited', 'provider_error', true], ['auth', 'unavailable', true], ['credits', 'unavailable', true], ['timeout', 'provider_error', false], ['network', 'provider_error', false], ['bad_response', 'provider_error', false]]) {
        const t = mk({ verifier: fakeVerifier({}, 'ok') });
        t.verifier.verify = async () => { throw new ProviderError(code); };
        assert.deepEqual(await email(t), { ok: true, body: { verdict: 'unknown', reason } }, code);
        assert.equal(await t.limiterStore.get(monthKey(t, 'email')), refunded ? 0 : 1, code); assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), refunded ? 0 : 3900, code);
        assert.deepEqual([t.store.ledger[0].outcome, t.store.ledger[0].estCostMicros], ['provider_error', refunded ? 0 : 3900]);
        assert.ok(t.logs.every((l) => !/example\.com/.test(l))); assert.ok(t.logs.some((l) => l.includes(`code=${code}`)));
    }
    const t = mk(); t.verifier.verify = async () => { throw new Error('raw vendor text with secret-ish detail'); };
    assert.equal((await email(t)).body.verdict, 'unknown'); assert.equal(t.logs.some((l) => /secret-ish/.test(l)), false);
});

test('S-1: refunds are bounded per project per day (a site that makes the provider fail cannot get unlimited free calls)', async () => {
    const t = mk({ env: { VERIFY_REFUNDS_PER_DAY: '3', VERIFY_IP_EMAIL_PER_HOUR: '1000', VERIFY_IP_GLOBAL_PER_HOUR: '1000' } });
    t.verifier.verify = async () => { throw new ProviderError('http_5xx'); };
    for (let i = 0; i < 6; i++) await email(t, { ip: `2.2.${i}.1`, address: `a${i}@example.com` });
    assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 3, 'only the first 3 failures were given back');
    assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 3 * 3900);
});

test('email: the free quota is 50 a month per project, then 429 with a friendly message; it renews next month; other projects are unaffected', async () => {
    const t = mk();
    for (let i = 0; i < 50; i++) assert.equal((await email(t, { ip: `5.5.${i}.1`, address: `u${i}@example.com` })).ok, true, `call ${i + 1}`);
    const r = await email(t, { ip: '5.5.99.1', address: 'one-more@example.com' });
    assert.equal(r.ok, false); assert.equal(r.reason, 'verify_monthly_quota'); assert.match(r.message, /free email checks .* this month/); assert.ok(r.retryAfterSec > 0 && r.retryAfterSec <= 31 * 86400);
    assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 50, 'the refused call did not move the counter');
    assert.equal(t.verifier.calls.length, 50);
    assert.equal((await t.svc.email({ appId: 'app-b', ip: '6.6.6.6', address: 'x@example.com' })).ok, true);
    t.clock.set(Date.UTC(2026, 11, 1, 0, 0, 5));
    assert.equal((await email(t, { ip: '7.7.7.7' })).ok, true);
});

test('email: per-project overrides (admin) change the caps; platform defaults change through the environment', async () => {
    const store = fakeVerifyStore(); store.settings.set('app-a', { unlocked: true, overrides: { freeVerificationsPerMonth: 2 } });
    const t = mk({ store });
    await email(t, { ip: '1.1.1.1' }); await email(t, { ip: '1.1.1.2' });
    assert.equal((await email(t, { ip: '1.1.1.3' })).reason, 'verify_monthly_quota');
    const t2 = mk({ env: { VERIFY_FREE_VERIFICATIONS_PER_MONTH: '1' } });
    await email(t2); assert.equal((await email(t2)).reason, 'verify_monthly_quota');
});

test('limits: per-project request cap (every kind, even free syntax checks), per-IP window, per-end-user window', async () => {
    let t = mk({ env: { VERIFY_REQUESTS_PER_DAY: '3' } });
    for (let i = 0; i < 3; i++) await email(t, { address: 'bad', ip: `2.2.2.${i}` });
    let r = await email(t, { ip: '2.2.2.9' }); assert.equal(r.reason, 'verify_request_cap'); assert.match(r.message, /limit for checks today/);
    t = mk({ env: { VERIFY_IP_EMAIL_PER_HOUR: '2' } });
    await email(t); await email(t);
    r = await email(t); assert.equal(r.reason, 'verify_rate_limited_ip'); assert.match(r.message, /network/);
    assert.equal((await email(t, { ip: '8.8.8.8' })).ok, true);
    t.clock.advance(3_600_000); assert.equal((await email(t)).ok, true);                  // next hour
    t = mk({ env: { VERIFY_USER_EMAIL_PER_HOUR: '2' } });
    await email(t, { userId: U1, ip: '3.3.3.1' }); await email(t, { userId: U1, ip: '3.3.3.2' });
    r = await email(t, { userId: U1, ip: '3.3.3.3' }); assert.equal(r.reason, 'verify_rate_limited_user'); assert.match(r.message, /too often/);
    assert.equal((await email(t, { userId: '22222222-2222-4222-8222-222222222222', ip: '3.3.3.4' })).ok, true);
});

test('suppression: a project\'s own record answers "invalid/suppressed" for that project; the platform list answers like a dead mailbox (no oracle); neither calls the provider or uses quota', async () => {
    const t = mk();
    t.store.appSuppressed.set(`app-a|${hashAddress(MK, 'info@example.com')}`, 'bounced'); t.store.suppressed.set(hashAddress(MK, 'sales@example.com'), { reason: 'operator' });
    assert.deepEqual(await email(t), { ok: true, body: { verdict: 'invalid', reason: 'suppressed' } });
    assert.deepEqual(await email(t, { address: 'sales@example.com', ip: '9.9.9.9' }), { ok: true, body: { verdict: 'invalid', reason: 'mailbox_not_found' } });
    assert.equal(t.verifier.calls.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0);
    assert.deepEqual(t.store.ledger.map((r) => r.outcome), ['suppressed', 'suppressed']);
    assert.equal((await t.svc.email({ appId: 'app-b', ip: '4.4.4.4', address: 'info@example.com' })).body.verdict, 'ok', 'another project is not affected by app-a\'s report');
});

test('M-2/N-1: a signed-in user can report only THEIR OWN address; reports about anyone else\'s address are accepted and ignored, so check-then-report cannot suppress another person', async () => {
    const t = mk(); t.store.endUsers.set(`app-a|${U1}`, 'me@example.com');
    const rep = (extra) => t.svc.report({ appId: 'app-a', userId: U1, ip: '1.1.1.1', address: 'me@example.com', outcome: 'bounced', ...extra });
    assert.equal((await t.svc.report({ appId: 'app-a', ip: '1.1.1.1', address: 'me@example.com', outcome: 'bounced' })).reason, 'unauthorized', 'signed out cannot report');
    // the attack: check someone else's address (so it has a ledger row), then report it
    await email(t, { address: 'victim@example.com' });
    assert.deepEqual(await rep({ address: 'victim@example.com' }), { ok: true, body: { ok: true } }, 'same answer as a real report: nothing to probe');
    assert.equal(t.store.appSuppressed.size, 0, 'the victim\'s address is not suppressed');
    assert.equal((await email(t, { address: 'victim@example.com', ip: '4.4.4.4' })).body.verdict, 'ok');
    // their own address works, in any spelling, and only for their own project
    assert.deepEqual(await rep({ address: 'ME@Example.com' }), { ok: true, body: { ok: true } });
    assert.equal(t.store.appSuppressed.size, 1); assert.equal(t.store.suppressed.size, 0, 'an app can never write the platform-wide list');
    assert.equal(JSON.stringify([...t.store.appSuppressed]).includes('example.com'), false);
    assert.equal((await email(t, { address: 'me@example.com', ip: '4.4.4.5' })).body.reason, 'suppressed');
    assert.equal((await t.svc.email({ appId: 'app-b', ip: '4.4.4.6', address: 'me@example.com' })).body.verdict, 'ok', 'another project is unaffected');
    assert.equal((await rep({ outcome: 'meh' })).reason, 'invalid_input'); assert.equal((await rep({ address: 'nope' })).reason, 'invalid_input');
    const noRecord = await t.svc.report({ appId: 'app-a', userId: '66666666-6666-4666-8666-666666666666', ip: '1.1.1.9', address: 'me@example.com', outcome: 'bounced' });
    assert.deepEqual(noRecord, { ok: true, body: { ok: true } }); assert.equal(t.store.appSuppressed.size, 1, 'a user with no account record changes nothing');
});

test('M-2: the poisoning chain end to end: an attacker project checks a victim address and reports it; the victim project and find are unaffected', async () => {
    const t = mk({ pages: withSite('info@acme.example.com') }); t.store.endUsers.set(`app-b|${U1}`, 'attacker@example.com');
    const evil = await t.svc.email({ appId: 'app-b', ip: '6.6.6.6', address: 'info@acme.example.com' }); assert.equal(evil.body.verdict, 'ok');
    await t.svc.report({ appId: 'app-b', userId: U1, ip: '6.6.6.7', address: 'info@acme.example.com', outcome: 'bounced' });
    assert.equal(t.store.suppressed.size, 0); assert.equal(t.store.appSuppressed.size, 0);
    const r = await find(t); assert.equal(r.body.address, 'info@acme.example.com', 'the victim\'s find still returns it');
    assert.equal((await email(t, { ip: '5.5.5.5', address: 'info@acme.example.com' })).body.verdict, 'ok');
});

test('operator suppress (platform-wide) and describe', async () => {
    const t = mk();
    assert.deepEqual(await t.svc.suppress({ address: 'Sales@Example.com', reason: 'operator' }), { ok: true });
    assert.equal((await email(t, { address: 'sales@example.com' })).body.reason, 'mailbox_not_found');
    assert.equal((await t.svc.suppress({ address: 'bad' })).reason, 'invalid_input');
    await email(t, { address: 'a@example.com', ip: '9.9.9.9' });
    const d = await t.svc.describe('app-a');
    assert.deepEqual(d, { enabled: true, unlocked: true, declared: true, overrides: {}, quotas: { freeVerificationsPerMonth: 50, freeFindsPerMonth: 10, findsPerDay: 200, requestsPerDay: 500 }, thisMonth: { verifications: 1, finds: 0 }, today: { finds: 0, requests: 2 }, providers: { verifier: true, search: true } });
});

test('a ledger write failure never breaks the call (metering must not cause an outage)', async () => {
    const t = mk(); const orig = t.store.recordLedger.bind(t.store);
    t.store.recordLedger = async () => { throw Object.assign(new Error('x'), { code: '53300' }); };
    assert.equal((await email(t)).body.verdict, 'ok'); assert.ok(t.logs.some((l) => /ledger write failed code=53300/.test(l)));
    t.store.recordLedger = orig;
});

test('find: signed-in only; a verified ok address is returned with its source page and metered as ONE billable unit (no charge)', async () => {
    const t = mk({ pages: withSite() });
    assert.deepEqual(await t.svc.find({ appId: 'app-a', ip: '1.1.1.1', input: FIND }), { ok: false, reason: 'unauthorized' });
    const r = await find(t);
    assert.deepEqual(r, { ok: true, body: { address: 'info@acme.example.com', source_url: 'https://acme.example.com/', verdict: 'ok', reason: 'deliverable' } });
    assert.deepEqual(t.store.ledger.map((x) => ({ kind: x.kind, outcome: x.outcome, billableUnits: x.billableUnits, estCostMicros: x.estCostMicros, verifierCalls: x.verifierCalls, searchCalls: x.searchCalls })), [{ kind: 'find', outcome: 'ok', billableUnits: 1, estCostMicros: 3900, verifierCalls: 1, searchCalls: 0 }]);
    assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 3900, 'the worst case was booked up front and replaced by the actual');
    assert.equal(JSON.stringify(t.store.ledger).includes('acme'), false);
});

test('find: only a verified ok is billable; risky, invalid, unknown and not found are metered with zero units', async () => {
    const cases = [['catch_all', 'risky'], ['invalid', 'invalid'], ['unknown', 'unknown']];
    for (const [raw, outcome] of cases) {
        const t = mk({ pages: withSite(), verifier: fakeVerifier({}, raw) });
        await find(t);
        assert.deepEqual([t.store.ledger[0].outcome, t.store.ledger[0].billableUnits], [outcome, 0], raw);
    }
    const t = mk({ pages: withSite('nothing published') });
    const r = await find(t);
    assert.deepEqual(r.body, { address: null, source_url: null, verdict: 'unknown', reason: 'no_general_address_published' });
    assert.deepEqual([t.store.ledger[0].outcome, t.store.ledger[0].billableUnits, t.store.ledger[0].searchCalls], ['not_found', 0, 1]);
});

test('find: quotas are 10 a month and 200 a day per project; a refusal moves no counter; the monthly one renews', async () => {
    let t = mk({ pages: withSite(), env: { VERIFY_IP_FIND_PER_HOUR: '1000', VERIFY_USER_FIND_PER_HOUR: '1000' } });
    for (let i = 0; i < 10; i++) assert.equal((await find(t, { ip: `1.1.${i}.1` })).ok, true, `find ${i + 1}`);
    const r = await find(t, { ip: '1.1.99.1' });
    assert.equal(r.reason, 'find_monthly_quota'); assert.match(r.message, /free address lookups/);
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 10);
    t.clock.set(Date.UTC(2026, 11, 1, 0, 0, 5)); assert.equal((await find(t, { ip: '2.2.2.2' })).ok, true);
    const store = fakeVerifyStore(); store.settings.set('app-a', { unlocked: true, overrides: { findsPerDay: 2, freeFindsPerMonth: 50 } });
    t = mk({ pages: withSite(), store, env: { VERIFY_IP_FIND_PER_HOUR: '1000', VERIFY_USER_FIND_PER_HOUR: '1000' } });
    await find(t, { ip: '3.3.3.1' }); await find(t, { ip: '3.3.3.2' });
    const d = await find(t, { ip: '3.3.3.3' });
    assert.equal(d.reason, 'find_daily_cap'); assert.match(d.message, /tomorrow/);
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 2, 'a daily-cap refusal does not use a monthly find');
    t.clock.advance(86_400_000); assert.equal((await find(t, { ip: '3.3.3.4' })).ok, true);
});

test('find: per-IP and per-end-user windows (5 an hour per person by default)', async () => {
    const t = mk({ pages: withSite() });
    for (let i = 0; i < 5; i++) assert.equal((await find(t, { ip: `4.4.${i}.1` })).ok, true);
    assert.equal((await find(t, { ip: '4.4.9.1' })).reason, 'verify_rate_limited_user');
    assert.equal((await find(t, { userId: '33333333-3333-4333-8333-333333333333', ip: '4.4.9.2' })).ok, true);
    const t2 = mk({ pages: withSite(), env: { VERIFY_IP_FIND_PER_HOUR: '1' } });
    await find(t2); assert.equal((await find(t2, { userId: '33333333-3333-4333-8333-333333333333' })).reason, 'verify_rate_limited_ip');
});

test('find: with a missing provider key it answers unknown/unavailable and costs nothing', async () => {
    for (const opts of [{ noSearcher: true }, { noVerifier: true }]) {
        const t = mk({ pages: withSite(), ...opts });
        assert.deepEqual(await find(t), { ok: true, body: { address: null, source_url: null, verdict: 'unknown', reason: 'unavailable' } });
        assert.equal(t.fetchImpl.log.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 0); assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 0);
        assert.equal(t.store.ledger[0].outcome, 'unavailable');
    }
});

test('find: a provider failure fails open to unknown. A failure that did no work gives the quotas back; after a paid search the spend stays booked and the ledger shows the real calls', async () => {
    let t = mk({ pages: withSite(), verifier: fakeVerifier({ 'info@acme.example.com': new ProviderError('http_5xx') }) });
    assert.deepEqual(await find(t), { ok: true, body: { address: null, source_url: null, verdict: 'unknown', reason: 'provider_error' } });
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 0); assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 0);
    assert.deepEqual([t.store.ledger[0].outcome, t.store.ledger[0].estCostMicros], ['provider_error', 0]);
    // S-1: the site shows nothing, the search provider is asked (paid), then the verifier fails
    t = mk({ pages: withSite('nothing here'), searcher: fakeSearcher(() => [{ url: 'https://acme.example.com/team', title: 't', text: 'info@acme.example.com' }]), verifier: fakeVerifier({ 'info@acme.example.com': new ProviderError('http_5xx') }) });
    const r = await find(t); assert.equal(r.body.reason, 'provider_error');
    assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 7000, 'the paid search stays booked');
    assert.deepEqual([t.store.ledger[0].estCostMicros, t.store.ledger[0].searchCalls, t.store.ledger[0].verifierCalls], [7000, 1, 0]);
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 1, 'a find that spent money keeps its quota unit');
    // a timeout is never given back, and the call that timed out is counted
    t = mk({ pages: withSite(), verifier: fakeVerifier({ 'info@acme.example.com': new ProviderError('timeout') }) });
    await find(t); assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 1); assert.equal(t.store.ledger[0].estCostMicros, 3900);
});

test('find: a refused (private) website makes no provider call and uses no quota', async () => {
    const t = mk({ pages: withSite() });
    const r = await find(t, { input: { ...FIND, website: 'https://127.0.0.1/' } });
    assert.equal(r.body.reason, 'blocked_host');
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 0); assert.equal(t.fetchImpl.log.length, 0); assert.equal(t.verifier.calls.length, 0);
    assert.deepEqual([t.store.ledger[0].outcome, t.store.ledger[0].billableUnits], ['not_found', 0]);
});

test('find: invalid input is a 400-style refusal before any counter beyond the request cap', async () => {
    const t = mk({ pages: withSite() });
    for (const input of [null, {}, { business: 'x', country: 'NZ' }, { business: 'Acme', country: '??' }, { business: 'jane@example.com', country: 'NZ' }]) {
        const r = await find(t, { input }); assert.equal(r.reason, 'invalid_input'); assert.ok(['input', 'business', 'country'].includes(r.detail));
    }
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 0);
});

test('find: suppressed addresses are never returned', async () => {
    const t = mk({ pages: withSite('info@acme.example.com contact@acme.example.com') });
    t.store.suppressed.set(hashAddress(MK, 'info@acme.example.com'), { reason: 'complained' });
    const r = await find(t);
    assert.equal(r.body.address, 'contact@acme.example.com'); assert.deepEqual(t.verifier.calls, ['contact@acme.example.com']);
});

test('spend: the kill switch stops every provider call (apps get "unknown"); a dry run (report mode) books but never refuses; enforce, the default, refuses', async () => {
    let t = mk({ pages: withSite(), env: { VERIFY_KILL_SWITCH: 'on' } });
    assert.deepEqual((await email(t)).body, { verdict: 'unknown', reason: 'paused' });
    assert.deepEqual((await find(t)).body, { address: null, source_url: null, verdict: 'unknown', reason: 'paused' });
    assert.equal(t.verifier.calls.length, 0); assert.equal(t.fetchImpl.log.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0);
    t = mk({ pages: withSite(), env: { VERIFY_DAILY_BUDGET_USD: '0.001', VERIFY_BUDGET_MODE: 'report' } });                          // ceiling below one call, report mode
    assert.equal((await email(t)).body.verdict, 'ok'); assert.equal((await t.spend.snapshot()).decisions.would_capacity, 1);
    t = mk({ pages: withSite(), env: { VERIFY_DAILY_BUDGET_USD: '0.001' } });
    assert.deepEqual((await email(t)).body, { verdict: 'unknown', reason: 'unavailable' });
    assert.equal(t.verifier.calls.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0, 'quota given back');
});

test('the service refuses to be built without a master key', () => {
    assert.throws(() => createVerifyService({ getConfig: () => ({}), masterKey: 'short' }), /master key/);
});

test('the network guard is in place: a stray global fetch fails loudly', async () => { await assert.rejects(() => globalThis.fetch('https://api.example.test/x'), /network is forbidden/); });

test('S-4: IPv6 addresses are limited per /64, and one address is limited across ALL apps together', async () => {
    assert.equal(ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:0db8:0001:0002::/64'); assert.equal(ipKey('2001:db8:1:2::1'), ipKey('2001:db8:1:2:ffff::9'));
    assert.equal(ipKey('::ffff:1.2.3.4'), '1.2.3.4'); assert.equal(ipKey('1.2.3.4'), '1.2.3.4'); assert.equal(ipKey(''), '');
    let t = mk({ env: { VERIFY_IP_EMAIL_PER_HOUR: '2' } });
    await email(t, { ip: '2001:db8:1:2::1' }); await email(t, { ip: '2001:db8:1:2:aaaa::2' });
    assert.equal((await email(t, { ip: '2001:db8:1:2:bbbb::3' })).reason, 'verify_rate_limited_ip', 'rotating inside a /64 does not help');
    assert.equal((await email(t, { ip: '2001:db8:1:3::1' })).ok, true, 'another /64 is another caller');
    t = mk({ env: { VERIFY_IP_GLOBAL_PER_HOUR: '3', VERIFY_IP_EMAIL_PER_HOUR: '100' } });
    for (let i = 0; i < 3; i++) assert.equal((await t.svc.email({ appId: i % 2 ? 'app-a' : 'app-b', ip: '7.7.7.7', address: 'a@example.com' })).ok, true);
    assert.equal((await t.svc.email({ appId: 'app-a', ip: '7.7.7.7', address: 'a@example.com' })).reason, 'verify_rate_limited_ip', 'switching apps does not reset the address window');
});

const stalledSite = () => async (u, init) => (String(u).endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));

test('M-5: one find has an overall deadline; a stalled site ends it with unknown/timeout and frees the slot', async () => {
    const t = mk({ env: { VERIFY_FIND_DEADLINE_MS: '1000', VERIFY_FETCH_TIMEOUT_MS: '60000' }, fetchOverride: stalledSite() });
    const t0 = Date.now(); const r = await find(t); const ms = Date.now() - t0;
    assert.deepEqual(r.body, { address: null, source_url: null, verdict: 'unknown', reason: 'timeout' }); assert.ok(ms < 4000, `${ms} ms`);
    assert.equal(t.verifier.calls.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 0, 'no paid call was made: no unit used');
});

test('M-5: at most VERIFY_MAX_CONCURRENT_FINDS finds run at once in a process; the next one answers unknown/busy at once and uses nothing', async () => {
    const t = mk({ env: { VERIFY_FIND_DEADLINE_MS: '1000', VERIFY_MAX_CONCURRENT_FINDS: '1', VERIFY_FETCH_TIMEOUT_MS: '60000', VERIFY_IP_FIND_PER_HOUR: '100' }, fetchOverride: stalledSite() });
    const first = find(t, { ip: '3.3.3.1' });
    await new Promise((r) => setTimeout(r, 50));
    const busy = await find(t, { ip: '3.3.3.2', userId: '44444444-4444-4444-8444-444444444444' });
    assert.deepEqual(busy.body, { address: null, source_url: null, verdict: 'unknown', reason: 'busy' });
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 1, 'only the running find holds a unit');
    await first;
    const after = await find(t, { ip: '3.3.3.3', userId: '55555555-5555-4555-8555-555555555555' }); assert.equal(after.body.reason, 'timeout', 'the slot was freed');
});

test('S-9: a source_url from the search provider must be https (a javascript: or http: URL is never returned)', async () => {
    for (const url of ['javascript://acme.example.com/%0Aalert(1)', 'http://acme.example.com/team', 'ftp://acme.example.com/x']) {
        const t = mk({ pages: withSite('nothing'), searcher: fakeSearcher(() => [{ url, title: 't', text: 'info@acme.example.com' }]) });
        const r = await find(t); assert.equal(r.body.address, null, url); assert.equal(t.verifier.calls.length, 0);
    }
});

test('S-A: 12 finds started at the same instant never exceed the concurrency cap (the slot is reserved before any await)', async () => {
    let inFlight = 0; let peak = 0;
    const slowSite = async (u) => {
        if (String(u).endsWith('/robots.txt')) return new Response('', { status: 404 });
        inFlight += 1; peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 120)); inFlight -= 1;
        return new Response('<html>info@acme.example.com</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    };
    const t = mk({ env: { VERIFY_MAX_CONCURRENT_FINDS: '4', VERIFY_FREE_FINDS_PER_MONTH: '100', VERIFY_IP_FIND_PER_HOUR: '1000', VERIFY_IP_GLOBAL_PER_HOUR: '1000', VERIFY_USER_FIND_PER_HOUR: '1000', VERIFY_DAILY_BUDGET_USD: '5' }, fetchOverride: slowSite });
    const uid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => find(t, { userId: uid(i), ip: `8.8.${i}.1` })));
    const busy = results.filter((r) => r.body?.reason === 'busy').length; const done = results.filter((r) => r.body?.verdict === 'ok').length;
    assert.ok(peak <= 4, `peak ${peak}`); assert.equal(busy, 8); assert.equal(done, 4);
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 4, 'a busy answer holds no unit');
    const after = await find(t, { userId: uid(99), ip: '8.9.9.9' }); assert.equal(after.body.verdict, 'ok', 'every slot was released');
});
