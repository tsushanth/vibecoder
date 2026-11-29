import test from 'node:test';
import assert from 'node:assert/strict';
import { realProgressOn, buildReportOn, planUsedOn, sanitizeStage, sanitizeReport, notesFor, withRealStage, recordBuildReport, readBuildReport, QUEUED_WINDOW_MS } from '../../lib/buildReport.js';

test('flags are off unless the variable is exactly "true"', () => {
    for (const f of [realProgressOn, buildReportOn, planUsedOn]) {
        assert.equal(f({}), false); assert.equal(f({ REAL_PROGRESS_ENABLED: '1', BUILD_REPORT_ENABLED: 'TRUE', PLAN_USED_ENABLED: 'yes' }), false);
    }
    assert.equal(realProgressOn({ REAL_PROGRESS_ENABLED: 'true' }), true);
    assert.equal(buildReportOn({ BUILD_REPORT_ENABLED: 'true' }), true);
    assert.equal(planUsedOn({ PLAN_USED_ENABLED: 'true' }), true);
});

test('sanitizeStage: only known stages; a reason only on failed, with a code of the expected shape', () => {
    assert.equal(sanitizeStage(null), null); assert.equal(sanitizeStage({}), null); assert.equal(sanitizeStage({ stage: 'x' }), null); assert.equal(sanitizeStage({ stage: 5 }), null);
    assert.deepEqual(sanitizeStage({ stage: 'checking', reason: { code: 'a', message: 'b' } }), { stage: 'checking' });
    assert.deepEqual(sanitizeStage({ stage: 'failed', reason: { code: 'timeout', message: ' a\n b ' } }), { stage: 'failed', reason: { code: 'timeout', message: 'a b' } });
    assert.deepEqual(sanitizeStage({ stage: 'failed', reason: { code: 'No!', message: 'x' } }), { stage: 'failed' });
    assert.deepEqual(sanitizeStage({ stage: 'failed', reason: { code: 'ok_code' } }), { stage: 'failed', reason: { code: 'ok_code', message: '' } });
});

test('sanitizeReport: keeps the expected shape, clips text, drops everything else', () => {
    assert.equal(sanitizeReport(null), null); assert.equal(sanitizeReport('x'), null); assert.equal(sanitizeReport({ v: 1 }), null); assert.equal(sanitizeReport({ check: { status: 'weird' } }), null);
    const r = sanitizeReport({ check: { status: 'passed', reason: null, extra: 1 }, image: { used: true, reason: 'x' }, plan: { used: true, items: 99 }, secret: 'no',
        requirements: [{ id: 'r1', kind: 'button', text: 't'.repeat(300), source: 'plan', status: 'pass', detail: 'd'.repeat(500) }, { status: 'bogus' }, null, ...Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, status: 'fail' }))] });
    assert.deepEqual(r.check, { status: 'passed', reason: null });
    assert.deepEqual(r.image, { used: true, reason: null });
    assert.deepEqual(r.plan, { used: true, items: 8 });
    assert.equal('secret' in r, false);
    assert.equal(r.requirements.length, 12); assert.equal(r.requirements[0].text.length, 100); assert.equal(r.requirements[0].detail.length, 160); assert.equal(r.requirements[0].source, 'plan');
});

test('notesFor: a skipped check and an unused picture each give one plain note; a passed check and a used picture give none', () => {
    assert.deepEqual(notesFor(null), []);
    assert.deepEqual(notesFor({ check: { status: 'passed' }, image: { used: true } }), []);
    for (const reason of ['no_browser_configured', 'browser_library_missing', 'browser_launch_failed', 'timeout', 'harness_error', 'something_new', null]) {
        const n = notesFor({ check: { status: 'skipped', reason } });
        assert.equal(n.length, 1); assert.ok(n[0].text.length > 30); assert.match(n[0].code, /^check_skipped:/);
    }
    for (const reason of ['model_without_image_input', 'image_too_large', 'image_unreadable', 'new_one']) {
        const n = notesFor({ image: { used: false, reason } });
        assert.equal(n.length, 1); assert.match(n[0].text, /reference picture was not used/);
    }
});

test('withRealStage: building with a worker stage, queued window, estimated fallback, ready with notes, failed with and without a reason', () => {
    const now = 1_000_000_000_000;
    const base = (status, ageMs, extra = {}) => ({ success: true, status, phase: 'p', detail: 'd', percent: 10, startedAt: new Date(now - ageMs).toISOString(), events: [], ...extra });
    assert.deepEqual(withRealStage(base('building', 99999), { entry: { stage: 'repairing' }, now }), { ...base('building', 99999), stage: 'repairing', stageSource: 'worker' });
    assert.equal(withRealStage(base('building', QUEUED_WINDOW_MS - 1), { entry: { phase: null }, now }).stage, 'queued');
    const est = withRealStage(base('building', QUEUED_WINDOW_MS + 1), { entry: null, now });
    assert.equal('stage' in est, false); assert.equal(est.stageSource, 'estimated');
    const ready = withRealStage(base('ready', 5), { entry: { notes: [{ code: 'a', text: 'b' }], checkStatus: 'skipped' }, now });
    assert.deepEqual([ready.stage, ready.checkStatus, ready.notes.length], ['ready', 'skipped', 1]);
    assert.equal('notes' in withRealStage(base('ready', 5), { entry: null, now }), false);
    const failed = withRealStage(base('failed', 5, { error: 'Build failed. Please retry.' }), { entry: { stage: 'failed', reason: { code: 'timeout', message: 'Too long.' } }, now });
    assert.deepEqual([failed.stage, failed.error, failed.reason.code], ['failed', 'Too long.', 'timeout']);
    assert.equal(withRealStage(base('failed', 5, { error: 'Build failed. Please retry.' }), { entry: { stage: 'failed', reason: { code: 'x_y', message: '' } }, now }).error, 'Build failed. Please retry.');
});

test('recordBuildReport / readBuildReport never throw and report false/null when the columns are missing', async () => {
    const warn = console.warn; console.warn = () => {};
    try {
        const bad = { from: () => ({ update: () => ({ eq: async () => ({ error: { code: '42703' } }) }) }) };
        assert.equal(await recordBuildReport(bad, 'p', { v: 1, check: { status: 'passed', reason: null } }), false);
        const throws = { from: () => { throw new Error('x'); } };
        assert.equal(await recordBuildReport(throws, 'p', { v: 1 }), false);
        assert.equal(await recordBuildReport(bad, 'p', null), false);
        assert.equal(await readBuildReport(throws, 'p'), null);
        const good = { from: () => ({ update: (payload) => ({ eq: async () => { good.payload = payload; return { error: null }; } }) }) };
        assert.equal(await recordBuildReport(good, 'p', { v: 1, check: { status: 'skipped', reason: 'timeout' } }), true);
        assert.deepEqual(good.payload, { check_status: 'skipped', check_reason: 'timeout', build_report: { v: 1, check: { status: 'skipped', reason: 'timeout' } } });
    } finally { console.warn = warn; }
});
