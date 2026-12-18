import test from 'node:test';
import assert from 'node:assert/strict';
import { startNextStepNotifySweep, sweepWanted, msUntilMinute } from '../../lib/nextStepNotifySweep.js';

test('the sweep starts only when NEXT_STEPS_NOTIFY_ENABLED is set to something other than off', () => {
    for (const v of [undefined, '', 'off', 'OFF', 'false', '0', 'no']) assert.equal(sweepWanted({ NEXT_STEPS_NOTIFY_ENABLED: v }), false, String(v));
    for (const v of ['true', 'dry', '2026-12-17T17:00:00Z']) assert.equal(sweepWanted({ NEXT_STEPS_NOTIFY_ENABLED: v }), true, v);
    assert.equal(startNextStepNotifySweep({ env: {}, log: () => {} }), null);
});

test('it runs at the configured minute of every hour, with --auto, and never overlaps itself', async () => {
    assert.equal(msUntilMinute(Date.parse('2026-12-17T16:10:00Z'), 17), 7 * 60_000);
    assert.equal(msUntilMinute(Date.parse('2026-12-17T16:17:00Z'), 17), 60 * 60_000);
    const timers = []; const calls = []; let release;
    const run = async (argv) => { calls.push(argv); await new Promise((r) => { release = r; }); return 0; };
    const s = startNextStepNotifySweep({ env: { NEXT_STEPS_NOTIFY_ENABLED: '2026-12-17T17:00:00Z' }, run, log: () => {}, now: () => Date.parse('2026-12-17T16:10:00Z'), setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; } });
    assert.equal(timers[0].ms, 7 * 60_000);
    const first = s.runOnce(); assert.equal(await s.runOnce(), null, 'a second run while one is busy is skipped');
    release(); assert.equal(await first, 0); assert.deepEqual(calls, [['--auto']]);
    s.stop();
});

test('a failing run is logged and never throws', async () => {
    const lines = [];
    const s = startNextStepNotifySweep({ env: { NEXT_STEPS_NOTIFY_ENABLED: 'dry' }, run: async () => { throw new Error('db down'); }, log: (l) => lines.push(l), setTimer: () => ({ unref() {} }) });
    assert.equal(await s.runOnce(), null); assert.match(lines.join('\n'), /run failed: db down/);
});
