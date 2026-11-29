import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVerifyConfig, killSwitchOn, modeOf, HARD_CEILING_USD } from '../config.js';
import { QUOTA_DEFS, defaultQuotas, validateQuotaOverrides, resolveQuotas, CAP_MESSAGES } from '../quotas.js';
import { loadConfig } from '../../proxy-app/config.js';

test('defaults: OFF, ENFORCE budget with a low ceiling, the free tier, no keys', () => {
    const c = loadVerifyConfig({});
    assert.equal(c.enabled, false); assert.equal(c.budgetMode, 'enforce');
    assert.deepEqual(c.quotas, { freeVerificationsPerMonth: 50, freeFindsPerMonth: 10, findsPerDay: 200, requestsPerDay: 500 });
    assert.equal(c.dailyBudgetMicros, 500_000);
    assert.deepEqual(c.limits, { ipEmailPerHour: 20, ipFindPerHour: 10, ipGlobalPerHour: 60, userEmailPerHour: 30, userFindPerHour: 5, refundsPerDay: 20 });
    assert.deepEqual([c.findDeadlineMs, c.fetchTimeoutMs, c.maxConcurrentFinds, c.botInfoUrl], [25_000, 10_000, 4, 'https://vibebuild.cc/verify-bot']);
    assert.deepEqual(c.costsMicros, { verify: 3900, search: 7000 });
    assert.deepEqual(c.warnings, []);
    assert.deepEqual(c.secrets, { emailKey: null, searchKey: null });
});

test('only the exact string "true" enables it', () => {
    for (const v of ['1', 'TRUE', 'yes', 'on', '', undefined, ' true']) assert.equal(loadVerifyConfig({ VERIFY_ENABLED: v }).enabled, false, String(v));
    assert.equal(loadVerifyConfig({ VERIFY_ENABLED: 'true' }).enabled, true);
});

test('keys come only from the documented env names and never show up when the config is printed or serialised', () => {
    const c = loadVerifyConfig({ VERIFY_ENABLED: 'true', VERIFY_EMAIL_API_KEY: ' email-key-fake-0001 ', VERIFY_SEARCH_API_KEY: 'search-key-fake-0002' });
    assert.deepEqual(c.secrets, { emailKey: 'email-key-fake-0001', searchKey: 'search-key-fake-0002' });
    for (const s of [JSON.stringify(c), JSON.stringify({ ...c }), String(Object.keys(c)), require_inspect(c)]) assert.equal(/fake-000/.test(s), false);
    // other providers' key variables are never read (names built at run time so no scanner mistakes this test for a leaked key)
    const others = { [`OPENAI_${'API_KEY'}`]: 'not-a-real-value', [`ANTHROPIC_${'API_KEY'}`]: 'not-a-real-value' };
    assert.deepEqual(loadVerifyConfig(others).secrets, { emailKey: null, searchKey: null });
});
import util from 'node:util';
const require_inspect = (o) => util.inspect(o, { depth: 5, showHidden: false });

test('caps are adjustable by config, clamped, and a bad value falls back to the default and names the setting (never an outage)', () => {
    const c = loadVerifyConfig({ VERIFY_FREE_VERIFICATIONS_PER_MONTH: '75', VERIFY_FREE_FINDS_PER_MONTH: '0', VERIFY_FINDS_PER_DAY: 'lots', VERIFY_REQUESTS_PER_DAY: '99999999999', VERIFY_IP_EMAIL_PER_HOUR: '-1', VERIFY_DAILY_BUDGET_USD: 'abc', VERIFY_COST_SEARCH_MICROS: '1.5', VERIFY_BOT_INFO_URL: 'http://insecure.test/', VERIFY_MAX_CONCURRENT_FINDS: '0' });
    assert.equal(c.quotas.freeVerificationsPerMonth, 75); assert.equal(c.quotas.freeFindsPerMonth, 0);
    assert.equal(c.quotas.findsPerDay, 200); assert.equal(c.quotas.requestsPerDay, 500);
    assert.equal(c.limits.ipEmailPerHour, 20); assert.equal(c.dailyBudgetMicros, 500_000); assert.equal(c.costsMicros.search, 7000); assert.equal(c.botInfoUrl, 'https://vibebuild.cc/verify-bot'); assert.equal(c.maxConcurrentFinds, 4);
    assert.deepEqual([...c.warnings].sort(), ['VERIFY_BOT_INFO_URL', 'VERIFY_COST_SEARCH_MICROS', 'VERIFY_DAILY_BUDGET_USD', 'VERIFY_FINDS_PER_DAY', 'VERIFY_IP_EMAIL_PER_HOUR', 'VERIFY_MAX_CONCURRENT_FINDS', 'VERIFY_REQUESTS_PER_DAY']);
    assert.equal(JSON.stringify(c.warnings).includes('lots'), false);
});

test('the environment can only LOWER the daily ceiling that lives in code', () => {
    assert.equal(loadVerifyConfig({ VERIFY_DAILY_BUDGET_USD: '0.25' }).dailyBudgetMicros, 250_000);
    assert.equal(loadVerifyConfig({ VERIFY_DAILY_BUDGET_USD: '0' }).dailyBudgetMicros, 0);
    assert.equal(loadVerifyConfig({ VERIFY_DAILY_BUDGET_USD: '500' }).dailyBudgetMicros, HARD_CEILING_USD * 1_000_000);
});

test('mode words follow the cost guard: off|report|enforce, 0/false/no read as off, a typo reads as enforce', () => {
    const w = [];
    assert.equal(modeOf('', 'report', 'X', w), 'report'); assert.equal(modeOf('report', 'enforce', 'X', w), 'report'); assert.equal(modeOf('ENFORCE', 'report', 'X', w), 'enforce'); assert.equal(modeOf('off', 'report', 'X', w), 'off');
    assert.equal(modeOf('false', 'report', 'X', w), 'off'); assert.equal(modeOf('enfroce', 'report', 'X', w), 'enforce');
    assert.equal(loadVerifyConfig({ VERIFY_BUDGET_MODE: 'enfroce' }).budgetMode, 'enforce');
});

test('kill switch: unset/0/false/off/no = running, anything else (including a typo) = stopped', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'no', ' OFF ']) assert.equal(killSwitchOn(v), false, String(v));
    for (const v of ['1', 'on', 'true', 'yes', 'stop', 'ofF!']) assert.equal(killSwitchOn(v), true, String(v));
});

test('the API\'s VIBEBUILD_KILL_SWITCH also stops provider spend here when it is set on this app and VERIFY_KILL_SWITCH is not; VERIFY_KILL_SWITCH wins when both are set', () => {
    assert.equal(killSwitchOn(loadVerifyConfig({ VIBEBUILD_KILL_SWITCH: '1' }).killSwitchRaw), true);
    assert.equal(killSwitchOn(loadVerifyConfig({}).killSwitchRaw), false);
    assert.equal(killSwitchOn(loadVerifyConfig({ VIBEBUILD_KILL_SWITCH: '1', VERIFY_KILL_SWITCH: 'off' }).killSwitchRaw), false);
    assert.equal(killSwitchOn(loadVerifyConfig({ VIBEBUILD_KILL_SWITCH: 'off', VERIFY_KILL_SWITCH: 'on' }).killSwitchRaw), true);
});

test('provider hosts can be replaced by https URLs only (a bad value is ignored and named)', () => {
    assert.deepEqual(loadVerifyConfig({ VERIFY_EMAIL_API_BASE: 'https://verifier.example.test', VERIFY_SEARCH_API_BASE: 'https://search.example.test' }).providerUrls, { email: 'https://verifier.example.test', search: 'https://search.example.test' });
    const bad = loadVerifyConfig({ VERIFY_EMAIL_API_BASE: 'http://verifier.example.test', VERIFY_SEARCH_API_BASE: 'nope' });
    assert.deepEqual(bad.providerUrls, {}); assert.deepEqual([...bad.warnings].sort(), ['VERIFY_EMAIL_API_BASE', 'VERIFY_SEARCH_API_BASE']);
});

test('quota data: definitions, override validation (replaces the whole set), junk in storage ignored', () => {
    assert.deepEqual(defaultQuotas(), { freeVerificationsPerMonth: 50, freeFindsPerMonth: 10, findsPerDay: 200, requestsPerDay: 500 });
    assert.deepEqual(validateQuotaOverrides({ freeFindsPerMonth: 25 }), { ok: true, overrides: { freeFindsPerMonth: 25 } });
    assert.deepEqual(validateQuotaOverrides({}), { ok: true, overrides: {} });
    for (const bad of [null, [], 'x', { nope: 1 }, { freeFindsPerMonth: -1 }, { freeFindsPerMonth: 1.5 }, { freeFindsPerMonth: '5' }, { findsPerDay: 10 ** 9 }]) assert.equal(validateQuotaOverrides(bad).ok, false, JSON.stringify(bad));
    assert.deepEqual(resolveQuotas(defaultQuotas(), { freeFindsPerMonth: 25, findsPerDay: -4, junk: 1, requestsPerDay: 'x' }), { ...defaultQuotas(), freeFindsPerMonth: 25 });
    assert.deepEqual(resolveQuotas(defaultQuotas(), null), defaultQuotas());
    assert.ok(Object.keys(QUOTA_DEFS).length === 4);
});

test('every cap message is one plain sentence with no price or upgrade wording', () => {
    for (const [code, m] of Object.entries(CAP_MESSAGES)) { assert.match(code, /^[a-z_]+$/); assert.match(m, /^[A-Z][^]*[.]$/); assert.equal(/upgrade|\$|price|pay|plan|credit/i.test(m), false, m); }
});

test('the proxy config carries the verify settings and stays valid with none of them set', () => {
    const base = { DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: 'ab'.repeat(32), OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PROXY_ADMIN_TOKEN: 'a'.repeat(40) };
    assert.equal(loadConfig(base).verify.enabled, false);
    assert.equal(loadConfig({ ...base, VERIFY_ENABLED: 'true', VERIFY_FREE_FINDS_PER_MONTH: '3' }).verify.quotas.freeFindsPerMonth, 3);
    assert.equal('verify' in JSON.parse(JSON.stringify(loadConfig({ ...base, VERIFY_SEARCH_API_KEY: 'search-key-fake-9' }))) && /search-key-fake-9/.test(JSON.stringify(loadConfig({ ...base, VERIFY_SEARCH_API_KEY: 'search-key-fake-9' }))), false);
});
