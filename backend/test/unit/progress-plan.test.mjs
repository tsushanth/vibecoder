import './../helpers/env.mjs';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');
stubSupabase(supabase, () => ({ data: [], error: null })); // browse/suggestion cache loads at import
const { _internals: I } = await import('../../routes/projects.routes.js');

beforeEach(() => I.buildProgress.clear());

test('progressRecord: percent is monotonic, clamped, rounded', () => {
    I.progressStart('p');
    I.progressRecord('p', { phase: 'generate', percent: 40 });
    I.progressRecord('p', { phase: 'fix', percent: 20 });       // regress attempt
    assert.equal(I.buildProgress.get('p').percent, 40);
    I.progressRecord('p', { phase: 'fix', percent: 55.6 });
    assert.equal(I.buildProgress.get('p').percent, 56);
    I.progressRecord('p', { phase: 'x', percent: 500 });
    assert.equal(I.buildProgress.get('p').percent, 100);
    I.progressRecord('p', { phase: 'x', percent: -5 });
    assert.equal(I.buildProgress.get('p').percent, 100);
});

test('progressRecord: non-numeric percent keeps previous; phase/detail truncation and defaults', () => {
    I.progressRecord('q', { phase: 'p'.repeat(100), message: 'm'.repeat(500), percent: 'abc' });
    const e = I.buildProgress.get('q');
    assert.equal(e.percent, 0);
    assert.equal(e.phase.length, 32);
    assert.equal(e.detail.length, 200);
    I.progressRecord('q', {});
    assert.equal(I.buildProgress.get('q').phase.length, 32, 'phase retained when omitted');
    I.progressRecord('r', {});
    assert.equal(I.buildProgress.get('r').phase, 'generate');
});

test('progressRecord: implicit entry creation and event cap of 50 (oldest dropped)', () => {
    for (let i = 0; i < 80; i++) I.progressRecord('c', { phase: 'generate', message: `m${i}`, percent: i });
    const ev = I.buildProgress.get('c').events;
    assert.equal(ev.length, I.PROGRESS_MAX_EVENTS);
    assert.equal(ev[0].message, 'm30');
    assert.equal(ev.at(-1).message, 'm79');
});

test('progressStart ignores falsy id and resets an existing entry', () => {
    I.progressStart(''); I.progressStart(null);
    assert.equal(I.buildProgress.size, 0);
    I.progressRecord('z', { phase: 'fix', percent: 70 });
    I.progressStart('z');
    assert.equal(I.buildProgress.get('z').percent, 0);
});

test('TTL sweep drops entries idle > 1h only', () => {
    I.progressRecord('old', { phase: 'a' }); I.progressRecord('new', { phase: 'a' });
    I.buildProgress.get('old').updatedAt = Date.now() - I.PROGRESS_TTL_MS - 1000;
    I.sweepProgress();
    assert.deepEqual([...I.buildProgress.keys()], ['new']);
    I.sweepProgress(Date.now() + I.PROGRESS_TTL_MS + 1000);
    assert.equal(I.buildProgress.size, 0);
});

test('payload: no timers. With no reported stage the build is "working", the same at any elapsed time', () => {
    const now = 1_000_000_000_000;
    const at = (s) => I.buildProgressPayload({ status: 'building', createdAt: new Date(now - s * 1000).toISOString(), entry: null, now });
    for (const s of [0, 59, 60, 95, 140, 9999, -50]) {
        const p = at(s);
        assert.deepEqual([p.stage, p.phase, p.percent, p.repaired], ['working', 'generate', 0, false], `t=${s}`);
        assert.deepEqual(p.events, []);
    }
    assert.equal(I.STAGE_VIEW.working.detail, 'Working on your app');
});

test('stages: queued until the build server takes it, then working, then what the worker reports', () => {
    I.progressStart('s');
    const pay = () => I.buildProgressPayload({ status: 'building', createdAt: null, entry: I.buildProgress.get('s') });
    assert.deepEqual([pay().stage, pay().phase, pay().percent], ['queued', 'generate', 0]);
    I.progressAccepted('s');
    assert.equal(pay().stage, 'working');
    I.progressRecord('s', { stage: 'generating', seq: 1 });
    assert.deepEqual([pay().stage, pay().phase, pay().percent, pay().detail], ['generating', 'generate', 10, 'Writing your app']);
    I.progressAccepted('s'); // a late accept never undoes a reported stage
    assert.equal(pay().stage, 'generating');
    I.progressRecord('s', { stage: 'checking', seq: 2 });
    assert.deepEqual([pay().stage, pay().phase, pay().percent, pay().repaired], ['checking', 'validate', 60, false]);
    I.progressRecord('s', { stage: 'repairing', seq: 3 });
    assert.deepEqual([pay().stage, pay().phase, pay().percent, pay().repaired], ['repairing', 'fix', 75, true]);
    I.progressRecord('s', { stage: 'checking', seq: 4 }); // the repair is checked again: the stage goes back, percent does not
    assert.deepEqual([pay().stage, pay().phase, pay().percent, pay().repaired], ['checking', 'validate', 75, true]);
    assert.deepEqual(pay().events.map((e) => e.stage), ['generating', 'checking', 'repairing', 'checking']);
});

test('stages: an update that arrives late (lower seq) is ignored; unknown stage names change nothing', () => {
    I.progressStart('o');
    I.progressRecord('o', { stage: 'repairing', seq: 3 });
    I.progressRecord('o', { stage: 'checking', seq: 2 });
    assert.equal(I.buildProgress.get('o').stage, 'repairing');
    I.progressRecord('o', { stage: 'polishing', seq: 4 });
    assert.equal(I.buildProgress.get('o').stage, 'repairing');
    I.progressRecord('o', { phase: 'validate' }); // an old-style update still means a real stage
    assert.equal(I.buildProgress.get('o').stage, 'checking');
});

test('stages: an update for a build this machine never saw start is a real stage, not "queued"', () => {
    I.progressRecord('n', { stage: 'checking', seq: 1 });
    assert.equal(I.buildProgress.get('n').stage, 'checking');
    I.progressRecord('m', {});
    assert.equal(I.buildProgress.get('m').stage, 'working');
});

test('payload: done and failed stages', () => {
    I.progressStart('d'); I.progressRecord('d', { stage: 'repairing', seq: 1 });
    const done = I.buildProgressPayload({ status: 'ready', createdAt: null, entry: I.buildProgress.get('d') });
    assert.deepEqual([done.stage, done.phase, done.percent, done.repaired], ['done', 'ready', 100, true]);
    const failed = I.buildProgressPayload({ status: 'failed', createdAt: null, entry: I.buildProgress.get('d') });
    assert.deepEqual([failed.stage, failed.status], ['failed', 'failed']);
});

test('payload: worker entry wins, percent capped at 99 while building', () => {
    I.progressRecord('w', { phase: 'polish', detail: 'Polishing', percent: 100 });
    const p = I.buildProgressPayload({ status: 'building', createdAt: new Date().toISOString(), entry: I.buildProgress.get('w') });
    assert.equal(p.phase, 'polish'); assert.equal(p.percent, 99); assert.equal(p.events.length, 1);
});

test('payload: ready / failed / unknown status', () => {
    const base = { createdAt: new Date().toISOString() };
    assert.deepEqual(
        (({ status, phase, percent }) => ({ status, phase, percent }))(I.buildProgressPayload({ ...base, status: 'ready', entry: null })),
        { status: 'ready', phase: 'ready', percent: 100 });
    const f = I.buildProgressPayload({ ...base, status: 'failed', entry: { phase: 'fix', percent: 42, events: [] } });
    assert.equal(f.status, 'failed'); assert.equal(f.percent, 42); assert.match(f.error, /retry/i);
    assert.equal(I.buildProgressPayload({ ...base, status: 'weird', entry: null }).status, 'ready'); // any non-building/failed = ready
});

test('payload: invalid createdAt does not produce NaN/Invalid Date', () => {
    const p = I.buildProgressPayload({ status: 'building', createdAt: 'garbage', entry: null, now: 5000 });
    assert.ok(Number.isFinite(p.percent)); assert.doesNotThrow(() => new Date(p.startedAt).toISOString());
});

test('normalizePlan', () => {
    const n = I.normalizePlan;
    assert.equal(n(null), null); assert.equal(n('x'), null);
    assert.equal(n({ summary: 'ok', features: [] }), null);
    assert.equal(n({ summary: '  ', features: ['a'] }), null);
    assert.equal(n({ summary: 's', features: 'a' }), null);
    assert.deepEqual(n({ summary: ' s ', features: ['a', 5, '  ', ' b '] }), { summary: 's', features: ['a', 'b'], style: 'Clean, modern, mobile-friendly' });
    const big = n({ summary: 's'.repeat(999), style: 'y'.repeat(999), features: Array.from({ length: 20 }, () => 'f'.repeat(300)) });
    assert.equal(big.summary.length, 400); assert.equal(big.style.length, 200);
    assert.equal(big.features.length, 8); assert.equal(big.features[0].length, 120);
});
