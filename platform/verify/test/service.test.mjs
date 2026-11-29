import './no-network.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifyService } from '../service.js';
import { createCrawler, createHostPacer } from '../crawler.js';
import { createSpendGuard, SPEND_KEY } from '../spend.js';
import { loadVerifyConfig } from '../config.js';
import { hashAddress } from '../address.js';
import { MK, memoryStore, fakeClock, fakeAppStore, fakeVerifyStore, fakeVerifier, fakeSearcher, fakeFetch, publicResolve, html, ProviderError } from './fakes.mjs';

function mk({ env = {}, verifier = fakeVerifier(), searcher = fakeSearcher(() => []), pages = {}, store = fakeVerifyStore(), apps, noVerifier = false, noSearcher = false } = {}) {
    const clock = fakeClock(); const limiterStore = memoryStore({ now: clock.now });
    const cfg = loadVerifyConfig({ VERIFY_ENABLED: 'true', ...env });
    const fetchImpl = fakeFetch({ 'https://acme.example.com/robots.txt': { status: 404 }, ...pages });
    const crawler = createCrawler({ fetchImpl, resolve: publicResolve, pacer: createHostPacer({ sleep: async () => {} }) });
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

test('gate: a store failure is "unavailable" (503), never a crash or a free pass', async () => {
    const t = mk(); t.store.failing = true;
    assert.deepEqual(await email(t), { ok: false, reason: 'unavailable' });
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
    assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 3900);            // booked in report mode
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

test('email: a provider failure fails open to unknown, gives the quota and the booking back, and logs only the code', async () => {
    for (const [code, reason] of [['timeout', 'provider_error'], ['http_5xx', 'provider_error'], ['rate_limited', 'provider_error'], ['auth', 'unavailable'], ['credits', 'unavailable']]) {
        const t = mk({ verifier: fakeVerifier({}, 'ok') });
        t.verifier.verify = async () => { throw new ProviderError(code); };
        assert.deepEqual(await email(t), { ok: true, body: { verdict: 'unknown', reason } }, code);
        assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0); assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 0);
        assert.equal(t.store.ledger[0].outcome, 'provider_error'); assert.equal(t.store.ledger[0].estCostMicros, 0);
        assert.ok(t.logs.every((l) => !/example\.com/.test(l))); assert.ok(t.logs.some((l) => l.includes(`code=${code}`)));
    }
    const t = mk(); t.verifier.verify = async () => { throw new Error('raw vendor text with secret-ish detail'); };
    assert.equal((await email(t)).body.verdict, 'unknown'); assert.equal(t.logs.some((l) => /secret-ish/.test(l)), false);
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

test('suppression list: a suppressed address is "invalid (suppressed)" with no provider call and no quota', async () => {
    const t = mk(); t.store.suppressed.set(hashAddress(MK, 'info@example.com'), { reason: 'bounced' });
    assert.deepEqual(await email(t), { ok: true, body: { verdict: 'invalid', reason: 'suppressed' } });
    assert.equal(t.verifier.calls.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0);
    assert.equal(t.store.ledger[0].outcome, 'suppressed');
});

test('bounce feedback: only for an address this project checked; then it is suppressed platform-wide; unknown addresses answer ok without effect', async () => {
    const t = mk();
    await email(t, { address: 'info@example.com' });
    assert.deepEqual(await t.svc.report({ appId: 'app-a', ip: '1.1.1.1', address: 'never-seen@example.com', outcome: 'bounced' }), { ok: true, body: { ok: true } });
    assert.equal(t.store.suppressed.size, 0, 'no effect for an address the project never checked');
    assert.deepEqual(await t.svc.report({ appId: 'app-b', ip: '1.1.1.2', address: 'info@example.com', outcome: 'bounced' }), { ok: true, body: { ok: true } });
    assert.equal(t.store.suppressed.size, 0, 'another project cannot suppress an address it did not check');
    assert.deepEqual(await t.svc.report({ appId: 'app-a', ip: '1.1.1.3', address: 'Info@Example.com', outcome: 'bounced' }), { ok: true, body: { ok: true } });
    assert.equal(t.store.suppressed.size, 1);
    assert.equal(JSON.stringify([...t.store.suppressed]).includes('example.com'), false);
    assert.equal((await t.svc.email({ appId: 'app-b', ip: '4.4.4.4', address: 'info@example.com' })).body.reason, 'suppressed');   // everyone is protected
    assert.equal((await t.svc.report({ appId: 'app-a', address: 'info@example.com', outcome: 'meh' })).reason, 'invalid_input');
    assert.equal((await t.svc.report({ appId: 'app-a', address: 'nope', outcome: 'bounced' })).reason, 'invalid_input');
});

test('operator suppress and describe', async () => {
    const t = mk();
    assert.deepEqual(await t.svc.suppress({ address: 'Sales@Example.com', reason: 'operator' }), { ok: true });
    assert.equal((await email(t, { address: 'sales@example.com' })).body.reason, 'suppressed');
    assert.equal((await t.svc.suppress({ address: 'bad' })).reason, 'invalid_input');
    await email(t, { address: 'a@example.com', ip: '9.9.9.9' });
    const d = await t.svc.describe('app-a');
    assert.deepEqual(d, { enabled: true, unlocked: true, overrides: {}, quotas: { freeVerificationsPerMonth: 50, freeFindsPerMonth: 10, findsPerDay: 200, requestsPerDay: 500 }, thisMonth: { verifications: 1, finds: 0 }, today: { finds: 0, requests: 2 }, providers: { verifier: true, search: true } });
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

test('find: a provider failure fails open to unknown and gives back the quotas and the booking', async () => {
    const t = mk({ pages: withSite(), verifier: fakeVerifier({ 'info@acme.example.com': new ProviderError('timeout') }) });
    assert.deepEqual(await find(t), { ok: true, body: { address: null, source_url: null, verdict: 'unknown', reason: 'provider_error' } });
    assert.equal(await t.limiterStore.get(monthKey(t, 'find')), 0); assert.equal(await t.limiterStore.get(SPEND_KEY('2026-11-29')), 0);
    assert.deepEqual([t.store.ledger[0].outcome, t.store.ledger[0].estCostMicros], ['provider_error', 0]);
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

test('spend: the kill switch stops every provider call (apps get "unknown"), the budget is booked in report mode and refuses only in enforce mode', async () => {
    let t = mk({ pages: withSite(), env: { VERIFY_KILL_SWITCH: 'on' } });
    assert.deepEqual((await email(t)).body, { verdict: 'unknown', reason: 'paused' });
    assert.deepEqual((await find(t)).body, { address: null, source_url: null, verdict: 'unknown', reason: 'paused' });
    assert.equal(t.verifier.calls.length, 0); assert.equal(t.fetchImpl.log.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0);
    t = mk({ pages: withSite(), env: { VERIFY_DAILY_BUDGET_USD: '0.001' } });                          // ceiling below one call, report mode
    assert.equal((await email(t)).body.verdict, 'ok'); assert.equal((await t.spend.snapshot()).decisions.would_capacity, 1);
    t = mk({ pages: withSite(), env: { VERIFY_DAILY_BUDGET_USD: '0.001', VERIFY_BUDGET_MODE: 'enforce' } });
    assert.deepEqual((await email(t)).body, { verdict: 'unknown', reason: 'unavailable' });
    assert.equal(t.verifier.calls.length, 0); assert.equal(await t.limiterStore.get(monthKey(t, 'email')), 0, 'quota given back');
});

test('the service refuses to be built without a master key', () => {
    assert.throws(() => createVerifyService({ getConfig: () => ({}), masterKey: 'short' }), /master key/);
});

test('the network guard is in place: a stray global fetch fails loudly', async () => { await assert.rejects(() => globalThis.fetch('https://api.example.test/x'), /network is forbidden/); });
