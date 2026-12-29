import test from 'node:test';
import assert from 'node:assert/strict';
import { autoRetryConfig, decideRetry, failCause, noteFailure, newJob, runCost, createBuildJobs, AUTO_RETRY_DEFAULTS } from '../../lib/autoRetry.js';

const on = autoRetryConfig({ AUTO_RETRY_ENABLED: 'true' });

test('config: off unless exactly "true"; defaults; values clamped', () => {
    for (const v of [undefined, '', '1', 'TRUE', 'yes']) assert.equal(autoRetryConfig({ AUTO_RETRY_ENABLED: v }).enabled, false);
    assert.equal(on.enabled, true);
    assert.equal(on.maxTries, 3); assert.equal(on.timeCapMs, 17 * 60_000); assert.equal(on.costCapUsd, 0.10); assert.equal(on.attemptMs, 480_000);
    const c = autoRetryConfig({ AUTO_RETRY_ENABLED: 'true', AUTO_RETRY_MAX_TRIES: '99', AUTO_RETRY_COST_CAP_USD: '50', AUTO_RETRY_TIME_CAP_MS: '1' });
    assert.equal(c.maxTries, 4); assert.equal(c.costCapUsd, 0.5); assert.equal(c.timeCapMs, 60_000);
    assert.equal(autoRetryConfig({ AUTO_RETRY_MAX_TRIES: 'abc' }).maxTries, AUTO_RETRY_DEFAULTS.maxTries);
});

test('failCause: the worker cause when known, else read from its words', () => {
    assert.equal(failCause({ cause: 'check_failed', message: 'x' }), 'check_failed');
    assert.equal(failCause({ cause: 'made_up', message: 'This change took too long and was not made.' }), 'timeout');
    assert.equal(failCause({ message: 'We could not finish this app safely: ...' }), 'scan_failed');
    assert.equal(failCause({ message: 'AI usage limit reached. Service resets at 8am' }), 'quota');
    assert.equal(failCause({ message: 'Could not apply the change. Please try again.' }), 'unknown');
});

test('decideRetry: off -> never', () => {
    const r = decideRetry(autoRetryConfig({}), newJob(0), { message: 'x' }, 1000);
    assert.deepEqual([r.retry, r.why], [false, 'off']);
});

test('decideRetry: a quick failure is retried twice, with 5 s then 15 s backoff, and the third failure is shown', () => {
    const job = newJob(0);
    let t = 100_000;
    noteFailure(on, job, { message: 'x', costUsd: 0.01 });
    let r = decideRetry(on, job, { message: 'x' }, t);
    assert.deepEqual([r.retry, r.waitMs], [true, 5_000]);
    job.tries = 2; t = 210_000;
    noteFailure(on, job, { message: 'x', costUsd: 0.01 });
    r = decideRetry(on, job, { message: 'x' }, t);
    assert.deepEqual([r.retry, r.waitMs], [true, 15_000]);
    job.tries = 3; t = 330_000;
    noteFailure(on, job, { message: 'x', costUsd: 0.01 });
    r = decideRetry(on, job, { message: 'x' }, t);
    assert.deepEqual([r.retry, r.why], [false, 'tries']);
});

test('decideRetry: a full-length (480 s) failure gets one retry inside 17 minutes, not two', () => {
    const job = newJob(0);
    assert.equal(decideRetry(on, job, { message: 'took too long' }, 482_000).retry, true); // 482 + 5 + 480 = 967 s <= 1020 s
    job.tries = 2;
    const r = decideRetry(on, job, { message: 'took too long' }, 970_000);
    assert.deepEqual([r.retry, r.why], [false, 'time']);
});

test('decideRetry: a change that may have reached the app, a quota or the day budget is never retried', () => {
    assert.equal(decideRetry(on, newJob(0), { message: 'x', change: true, committed: true }, 1).why, 'committed');
    assert.equal(decideRetry(on, newJob(0), { message: 'x', change: true }, 1).why, 'committed'); // unknown counts as reached
    assert.equal(decideRetry(on, newJob(0), { message: 'x', change: true, committed: false }, 1).retry, true);
    assert.equal(decideRetry(on, newJob(0), { cause: 'budget', message: 'x' }, 1).why, 'budget');
    assert.equal(decideRetry(on, newJob(0), { message: 'AI usage limit reached.' }, 1).why, 'quota');
});

test('decideRetry: a safety-scan failure gets at most one more try', () => {
    const job = newJob(0);
    const scan = { message: 'We could not finish this app safely' };
    noteFailure(on, job, scan);
    assert.equal(decideRetry(on, job, scan, 1000).retry, true);
    job.tries = 2; noteFailure(on, job, scan);
    assert.equal(decideRetry(on, job, scan, 2000).why, 'scan_again');
});

test('decideRetry: the per-job cost cap stops retries; an unreported cost counts as the estimate', () => {
    const job = newJob(0);
    noteFailure(on, job, { message: 'x', costUsd: 0.09 });
    assert.equal(decideRetry(on, job, { message: 'x' }, 1000).why, 'cost'); // 0.09 + 0.024 > 0.10
    assert.equal(runCost(on, undefined), 0.024); assert.equal(runCost(on, 0.003), 0.003); assert.equal(runCost(on, 'x'), 0.024);
    const zero = autoRetryConfig({ AUTO_RETRY_ENABLED: 'true', AUTO_RETRY_COST_CAP_USD: '0' });
    assert.equal(decideRetry(zero, newJob(0), { message: 'x' }, 1).why, 'cost');
});

test('build jobs: bounded and expiring', () => {
    let t = 0;
    const jobs = createBuildJobs({ max: 2, ttlMs: 1000, now: () => t });
    jobs.remember('a', { body: { p: 1 } }); jobs.remember('b', { body: {} }); jobs.remember('c', { body: {} });
    assert.equal(jobs.get('a'), null); assert.equal(jobs.size(), 2);
    assert.equal(jobs.get('b').job.tries, 1);
    t = 2000; assert.equal(jobs.get('b'), null);
    jobs.remember('d', { body: {} }); jobs.forget('d'); assert.equal(jobs.get('d'), null);
});
