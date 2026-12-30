import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverCallback } from '../lib/callback.js';
import { createStreakGate, _setSink, reportFailure } from '../lib/failureReporter.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the reporter copies in deploy-server, build-monitor and sms-bot are identical to worker/lib', () => {
    const ref = fs.readFileSync(path.join(ROOT, 'worker/lib/failureReporter.js'), 'utf8');
    for (const d of ['deploy-server', 'build-monitor', 'sms-bot']) assert.equal(fs.readFileSync(path.join(ROOT, d, 'failureReporter.js'), 'utf8'), ref, `${d}/failureReporter.js drifted`);
});

test('callback: 2xx is delivered and silent; non-2xx and network errors report once, content-free', async () => {
    const got = []; const report = (flow, err, ctx) => got.push({ flow, msg: err.message, ctx });
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S', bundle: 'B' }, 1000, 'ready', { fetchImpl: async () => new Response('{}', { status: 200 }), report }), true);
    assert.equal(got.length, 0);
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: async () => new Response('no', { status: 401 }), report }), false);
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'failed', { fetchImpl: async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1'), { name: 'TypeError' }); }, report, retryDelays: [] }), false);
    assert.deepEqual(got, [
        { flow: 'worker:callback_failed', msg: 'build result callback rejected by the API', ctx: { http_status: '401', outcome: 'ready' } },
        { flow: 'worker:callback_failed', msg: 'build result callback could not reach the API', ctx: { error_name: 'TypeError', outcome: 'failed' } },
    ]);
    assert.equal(JSON.stringify(got).includes('10.0.0.1'), false);
});

test('callback: every failure is also logged with the request id and the HTTP status, never the payload', async () => {
    const lines = []; const log = (l) => lines.push(l); const report = () => {};
    await deliverCallback('http://api.test/x', { secret: 'S', question: 'Q?' }, 1000, 'question', { fetchImpl: async () => new Response('no', { status: 502 }), report, log, requestId: 'req-1', retryDelays: [] });
    await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'reply', { fetchImpl: async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1'), { name: 'TypeError' }); }, report, log, requestId: 'req-2', retryDelays: [] });
    await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: async () => new Response('{}', { status: 200 }), report, log, requestId: 'req-3' });
    assert.deepEqual(lines, ['[req-1] question callback rejected: HTTP 502', '[req-2] reply callback failed: TypeError']);
});

test('callback: a proxy 502/503/504 or no connection (API mid-deploy) is asked again; 4xx and timeouts are not', async () => {
    const got = []; const report = (flow, err, ctx) => got.push({ flow, msg: err.message, ctx });
    const waits = []; const sleep = async (ms) => { waits.push(ms); };
    const seq = (...answers) => { let i = 0; return async () => { const a = answers[i++]; if (a instanceof Error) throw a; return new Response('x', { status: a }); }; };
    const noConn = () => Object.assign(new Error('fetch failed'), { name: 'TypeError' });
    // 25 Dec: one 502 during an API deploy lost a finished build; now the second try delivers it
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: seq(502, 200), report, sleep, log: () => {} }), true);
    assert.deepEqual(waits, [3000]); assert.equal(got.length, 0);
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: seq(noConn(), 503, 200), report, sleep, log: () => {} }), true);
    assert.deepEqual(waits, [3000, 3000, 10000]); assert.equal(got.length, 0);
    // still down after both waits: reported once, with the try count
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: seq(502, 502, 504), report, sleep, log: () => {} }), false);
    assert.deepEqual(got, [{ flow: 'worker:callback_failed', msg: 'build result callback rejected by the API', ctx: { http_status: '504', outcome: 'ready', attempts: '3' } }]);
    // the API answered and said no, or may have saved it and answered slowly: never asked again
    got.length = 0; waits.length = 0;
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: seq(401, 200), report, sleep, log: () => {} }), false);
    assert.equal(await deliverCallback('http://api.test/x', { secret: 'S' }, 1000, 'ready', { fetchImpl: seq(Object.assign(new Error('t'), { name: 'TimeoutError' }), 200), report, sleep, log: () => {} }), false);
    assert.deepEqual(waits, []); assert.equal(got.length, 2);
});

test('streak gate: trips once at the threshold, resets on success', () => {
    const trips = []; const g = createStreakGate(3, (w) => trips.push(w));
    g.fail('a'); g.fail('b'); assert.equal(trips.length, 0);
    g.fail('c'); g.fail('d'); assert.deepEqual(trips, ['c']);
    g.ok(); g.fail('e'); g.fail('f'); assert.equal(trips.length, 1); g.fail('g'); assert.deepEqual(trips, ['c', 'g']);
});

test('reporter is silent under NODE_ENV=test unless a sink is set', async () => {
    const got = []; reportFailure('x', new Error('silent')); _setSink((r) => got.push(r)); reportFailure('x', new Error('seen'), { a: '1' }); await new Promise((r) => setTimeout(r, 10)); _setSink(null);
    assert.deepEqual(got, [{ kind: 'failure', flow: 'x', message: 'seen', context: { a: '1' } }]);
});

test('under node --test the reporter never posts to the production endpoint (a stray reportFailure once emailed the owner as vibebuild/x)', async () => {
    const calls = []; const real = globalThis.fetch;
    globalThis.fetch = async (...a) => { calls.push(a); return new Response('{}', { status: 200 }); };
    try {
        assert.ok(process.env.NODE_TEST_CONTEXT, 'sanity: running under the node test runner');
        reportFailure('x', new Error('must not leave the process'));
        await new Promise((r) => setTimeout(r, 20));
    } finally { globalThis.fetch = real; }
    assert.equal(calls.length, 0, 'no network call to the reporter');
});
