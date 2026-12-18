import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  dnsRecordsFor, isRootDomain, showsDnsPanel, domainStatusLabel, shouldPollVerify, scheduleVerifyPoll, POLL_LIMIT, POLL_EVERY_MS,
} from './domainPanel.ts';

const base = {
  success: true, hasDomain: true, domain: 'www.example.com', status: 'pending', cnameTarget: 'my-app.vibebuild.cc',
  txtRecord: null, txtValue: null, sslCertificateId: null, lastCheckedAt: null, createdAt: null,
};
const flagOff = (over = {}) => ({ ...base, ...over });
const flagOn = (over = {}) => ({ ...base, state: 'pending_dns', ...over });

// ---- Item 3: records without the server's guide (flag off or an older server) -------------------------------------

const APEX = { a: ['66.241.125.51'], aaaa: ['2a09:8280:1::117:24da:0'] };

test('fallback records: root domains get A/AAAA, every subdomain depth gets one CNAME with the whole host part', () => {
  const cases: [string, string, string][] = [
    // domain, expected kind, expected Name column
    ['example.com', 'root', '@'],
    ['www.example.com', 'subdomain', 'www'],
    ['app.dev.example.com', 'subdomain', 'app.dev'],
    ['example.co.uk', 'root', '@'],
    ['www.example.co.uk', 'subdomain', 'www'],
    ['app.dev.example.co.uk', 'subdomain', 'app.dev'],
    ['mybrand.com.ru', 'root', '@'],
    ['mybrand.com.es', 'root', '@'],
    ['school.example.edu.au', 'subdomain', 'school'],
    ['example.com.br', 'root', '@'],
  ];
  for (const [domain, kind, name] of cases) {
    const records = dnsRecordsFor(flagOff({ domain, apexRecords: APEX }));
    assert.equal(isRootDomain(flagOff({ domain })), kind === 'root', domain);
    if (kind === 'root') {
      assert.deepEqual(records.map((r) => [r.type, r.host]), [['A', '@'], ['AAAA', '@']], domain);
    } else {
      assert.deepEqual(records.map((r) => [r.type, r.host, r.value]), [['CNAME', name, 'my-app.vibebuild.cc']], domain);
    }
  }
});

test('fallback: a root domain without addresses from the server still shows what older builds showed (a record at @)', () => {
  const records = dnsRecordsFor(flagOff({ domain: 'example.co.uk' }));
  assert.equal(records.length, 1);
  assert.equal(records[0].host, '@');
});

test('the server guide wins when the server sends one', () => {
  const guide = { kind: 'subdomain' as const, recommended: [{ type: 'CNAME', host: 'x', fullName: 'x.y.z', value: 'v', ttl: 300 }], notes: [] };
  assert.deepEqual(dnsRecordsFor(flagOn({ guide })), guide.recommended);
  const txt = { type: 'TXT', host: '_vibebuilder.x', fullName: '_vibebuilder.x.y.z', value: 'vibe-verify-1', ttl: 300 };
  assert.deepEqual(dnsRecordsFor(flagOn({ guide: { ...guide, ownershipTxt: txt } })), [...guide.recommended, txt], 'the ownership record is shown with the others');
  assert.equal(isRootDomain(flagOn({ guide: { ...guide, kind: 'root' as const } })), true);
});

// ---- Item 2: nothing new happens with the flag off ----------------------------------------------------------------

test('flag off: never polls, whatever the status', () => {
  for (const status of ['pending', 'verified', 'ssl_provisioning', 'active', 'failed']) {
    assert.equal(shouldPollVerify(flagOff({ status })), false, status);
  }
});

test('flag on: polls only while the certificate is being issued', () => {
  assert.equal(shouldPollVerify(flagOn({ status: 'ssl_provisioning', state: 'waiting_certificate' })), true);
  assert.equal(shouldPollVerify(flagOn({ status: 'verified', state: 'waiting_certificate' })), true);
  for (const status of ['pending', 'active', 'failed']) assert.equal(shouldPollVerify(flagOn({ status })), false, status);
});

function fakeTimers() {
  const scheduled: { fn: () => void; ms: number; cleared: boolean }[] = [];
  return {
    scheduled,
    set: (fn: () => void, ms: number) => { const t = { fn, ms, cleared: false }; scheduled.push(t); return t; },
    clear: (t: unknown) => { (t as { cleared: boolean }).cleared = true; },
  };
}

test('flag off: zero timers scheduled and zero Verify requests, even in the state that polled before', () => {
  const timers = fakeTimers();
  let requests = 0;
  const state = { polls: 0 };
  const cancel = scheduleVerifyPoll({
    status: flagOff({ status: 'ssl_provisioning' }), isVerifying: false, state, verify: () => { requests += 1; },
    setTimer: timers.set, clearTimer: timers.clear,
  });
  assert.equal(timers.scheduled.length, 0);
  assert.equal(requests, 0);
  assert.equal(state.polls, 0);
  cancel();
});

test('flag on: one Verify per 10 s, stops after the limit, and not while a Verify is already running', () => {
  const timers = fakeTimers();
  let requests = 0;
  const state = { polls: 0 };
  const run = (isVerifying = false) => scheduleVerifyPoll({
    status: flagOn({ status: 'ssl_provisioning', state: 'waiting_certificate' }), isVerifying, state,
    verify: () => { requests += 1; }, setTimer: timers.set, clearTimer: timers.clear,
  });
  run(true);
  assert.equal(timers.scheduled.length, 0);
  for (let i = 0; i < POLL_LIMIT + 3; i += 1) {
    const before = timers.scheduled.length;
    run();
    if (timers.scheduled.length > before) {
      const t = timers.scheduled[timers.scheduled.length - 1];
      assert.equal(t.ms, POLL_EVERY_MS);
      t.fn();
    }
  }
  assert.equal(requests, POLL_LIMIT);
});

test('flag on: leaving the waiting state resets the counter and cancelling clears the timer', () => {
  const timers = fakeTimers();
  const state = { polls: 5 };
  const cancel = scheduleVerifyPoll({
    status: flagOn({ status: 'ssl_provisioning', state: 'waiting_certificate' }), isVerifying: false, state, verify: () => {},
    setTimer: timers.set, clearTimer: timers.clear,
  });
  cancel();
  assert.equal(timers.scheduled[0].cleared, true);
  scheduleVerifyPoll({ status: flagOn({ status: 'active', state: 'live' }), isVerifying: false, state, verify: () => {}, setTimer: timers.set, clearTimer: timers.clear });
  assert.equal(state.polls, 0);
});

test('the panel component polls only through scheduleVerifyPoll (no timer of its own)', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../components/builder/DomainDnsPanel.tsx', import.meta.url)), 'utf8');
  assert.ok(src.includes('scheduleVerifyPoll('));
  assert.ok(!/\bsetTimeout\(/.test(src), 'DomainDnsPanel must not set its own timers');
  assert.ok(!/\bsetInterval\(/.test(src));
});

// ---- Flag off: what is shown stays what main showed ---------------------------------------------------------------

test('flag off: the records panel shows only for a pending domain, as before; labels as before', () => {
  assert.equal(showsDnsPanel(flagOff({ status: 'pending' })), true);
  for (const status of ['verified', 'ssl_provisioning', 'failed', 'active']) assert.equal(showsDnsPanel(flagOff({ status })), false, status);
  assert.equal(showsDnsPanel(flagOff({ status: 'pending', cnameTarget: null })), false);
  assert.equal(domainStatusLabel(flagOff({ status: 'ssl_provisioning' })), 'domainPending');
  assert.equal(domainStatusLabel(flagOff({ status: 'failed' })), 'domainPending');
  assert.equal(domainStatusLabel(flagOff({ status: 'verified' })), 'domainVerified');
  assert.equal(domainStatusLabel(flagOff({ status: 'active' })), 'domainActive');
});

test('flag on: the panel shows for every state but live; certificate and failed states get their own labels', () => {
  for (const status of ['pending', 'ssl_provisioning', 'verified', 'failed']) assert.equal(showsDnsPanel(flagOn({ status })), true, status);
  assert.equal(showsDnsPanel(flagOn({ status: 'active', state: 'live' })), false);
  assert.equal(domainStatusLabel(flagOn({ status: 'ssl_provisioning' })), 'domainVerified');
  assert.equal(domainStatusLabel(flagOn({ status: 'failed', state: 'failed' })), 'domainFailed');
});

test('the web copy of the suffix module is byte-for-byte the backend copy', (t) => {
  const backend = fileURLToPath(new URL('../../../backend/services/domainSuffix.mjs', import.meta.url));
  if (!fs.existsSync(backend)) return t.skip('backend/ is not part of this checkout');
  const here = fileURLToPath(new URL('./domainSuffix.mjs', import.meta.url));
  assert.equal(fs.readFileSync(here, 'utf8'), fs.readFileSync(backend, 'utf8'));
});
