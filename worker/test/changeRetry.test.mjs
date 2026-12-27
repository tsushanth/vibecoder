// A change whose models failed for provider reasons gets one more try (lib/generate.js retryChange), and the change loop reaches the
// openai-direct route when OpenRouter refuses openai/* (lib/toolloop.js fallbackModel). Nothing is called out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApp, retryChange, retryableChange } from '../lib/generate.js';
import { ProviderError } from '../lib/llm.js';
import { runToolLoop, toolLoopConfig } from '../lib/toolloop.js';
import { staticChecks } from '../lib/checks.js';

const GOOD_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="out">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('out').textContent='ok'}</script></body></html>`;
const fail = (cause, attempts = [{ model: 'm', cause }], costUsd = 0.01) => ({ ok: false, cause, attempts, costUsd });
const okResult = { ok: true, files: { 'index.html': 'x' }, model: 'm2', attempts: [{ model: 'm2', ok: true, cause: 'ok' }], costUsd: 0.02 };
const clock = () => { let t = 0; return { now: () => t, advance: (ms) => { t += ms; }, sleep: async (ms) => { t += ms; } }; };

test('which failures are retried: provider and timeout causes, or a model that never got to answer; never scan or budget', () => {
    assert.equal(retryableChange(fail('provider_error')), true);
    assert.equal(retryableChange(fail('timeout')), true);
    assert.equal(retryableChange(fail('check_failed', [{ model: 'a', cause: 'check_failed' }, { model: 'b', cause: 'timeout' }])), true);
    assert.equal(retryableChange(fail('check_failed', [{ model: 'a', cause: 'check_failed' }])), false);
    assert.equal(retryableChange(fail('no_files', [{ model: 'a', cause: 'no_files' }])), false);
    assert.equal(retryableChange(fail('scan_failed', [{ model: 'a', cause: 'scan_failed' }, { model: 'b', cause: 'provider_error' }])), false);
    assert.equal(retryableChange(fail('budget')), false);
    assert.equal(retryableChange(okResult), false);
});

test('a change that failed on a provider error is tried once more with the time that is left, costs and attempts added', async () => {
    const c = clock();
    const runs = [];
    const run = async (ms, again) => { runs.push({ ms, again }); c.advance(60_000); return again ? okResult : fail('provider_error'); };
    const events = [];
    const r = await retryChange(run, { kind: 'tweak', deadlineMs: 480_000, minMs: 150_000, pauseMs: 5000, now: c.now, sleep: c.sleep, onRetry: (f) => events.push(f) });
    assert.deepEqual(runs, [{ ms: 480_000, again: false }, { ms: 480_000 - 60_000 - 5000, again: true }]);
    assert.equal(r.ok, true);
    assert.equal(r.model, 'm2');
    assert.ok(Math.abs(r.costUsd - 0.03) < 1e-9);
    assert.deepEqual(r.attempts.map((a) => [a.model, a.cause, !!a.retry]), [['m', 'provider_error', false], ['m2', 'ok', true]]);
    assert.deepEqual(r.retried, { first: 'provider_error', ok: true, leftMs: 415_000 });
    assert.deepEqual(events, [{ first: 'provider_error', leftMs: 415_000 }]);
});

test('only once, and only for a change: a second failure is returned as it is', async () => {
    let n = 0;
    const r = await retryChange(async () => { n += 1; return fail('provider_error'); }, { kind: 'tweak', sleep: async () => {} });
    assert.equal(n, 2);
    assert.equal(r.ok, false); assert.equal(r.retried.ok, false); assert.equal(r.attempts.length, 2);
    n = 0;
    const g = await retryChange(async () => { n += 1; return fail('provider_error'); }, { kind: 'generate', sleep: async () => {} });
    assert.equal(n, 1); assert.equal(g.retried, undefined);
});

test('no second try when it cannot finish inside the deadline, the day budget is used, or every model is skipped', async () => {
    const c = clock();
    let n = 0;
    const slow = async () => { n += 1; c.advance(400_000); return fail('timeout'); };
    let r = await retryChange(slow, { kind: 'tweak', deadlineMs: 480_000, minMs: 150_000, now: c.now, sleep: c.sleep });
    assert.equal(n, 1); assert.equal(r.retrySkipped, 'time');
    n = 0;
    r = await retryChange(async () => { n += 1; return fail('provider_error'); }, { kind: 'tweak', llm: { dailyBudgetUsd: 5, spentToday: 5.01 }, sleep: async () => {} });
    assert.equal(n, 1); assert.equal(r.retrySkipped, 'budget');
    n = 0;
    r = await retryChange(async () => { n += 1; return fail('provider_error'); }, { kind: 'tweak', llm: { dailyBudgetUsd: 5, spentToday: 1, isOpen: () => true }, models: ['a', 'b'], sleep: async () => {} });
    assert.equal(n, 1); assert.equal(r.retrySkipped, 'no_model');
    n = 0;
    r = await retryChange(async () => { n += 1; return fail('provider_error'); }, { kind: 'tweak', minMs: Infinity, sleep: async () => {} }); // CHANGE_RETRY=off
    assert.equal(n, 1); assert.equal(r.retrySkipped, 'time');
});

test('end to end with the generator: a change whose only model failed on a 502 succeeds on the second try', async () => {
    let calls = 0;
    const llm = {
        dailyBudgetUsd: 5, spentToday: 0, isOpen: () => false,
        async chat() { calls += 1; if (calls === 1) throw new ProviderError('HTTP 502', { retryable: true, status: 502 }); return { text: `<file path="index.html">\n${GOOD_HTML}\n</file>`, costUsd: 0.004 }; },
    };
    const args = { prompt: 'make it red', kind: 'tweak', existing: { 'index.html': GOOD_HTML.replace('go', 'run') }, llm, models: ['openai-direct/gpt-5.6-luna'], rules: 'R', check: async (f) => staticChecks(f) };
    const r = await retryChange((ms) => generateApp({ ...args, deadlineMs: ms }), { kind: 'tweak', llm, models: args.models, sleep: async () => {} });
    assert.equal(r.ok, true);
    assert.equal(calls, 2);
    assert.equal(r.retried.first, 'provider_error');
});

// ---------- the change loop's model route
const HTML = GOOD_HTML;
const loopCfg = (env = {}) => ({ ...toolLoopConfig({ TOOL_LOOP_ENABLED: 'true', ...env }), reserveMs: 0 });

test('loop config: openai/* falls back to the same model on openai-direct/, none turns it off, another model has none by default', () => {
    assert.equal(toolLoopConfig({}).fallbackModel, 'openai-direct/gpt-5.6-luna');
    assert.equal(toolLoopConfig({ TOOL_LOOP_FALLBACK_MODEL: 'none' }).fallbackModel, null);
    assert.equal(toolLoopConfig({ TOOL_LOOP_MODEL: 'deepseek/deepseek-v4-pro' }).fallbackModel, null);
    assert.equal(toolLoopConfig({ TOOL_LOOP_MODEL: 'deepseek/deepseek-v4-pro', TOOL_LOOP_FALLBACK_MODEL: 'openai-direct/gpt-5.6-luna' }).fallbackModel, 'openai-direct/gpt-5.6-luna');
});

function loopLlm({ open = new Set(), refuse = new Set() } = {}) {
    const asked = [];
    return {
        asked,
        isOpen: (m) => open.has(m),
        async chat(args) {
            asked.push(args.model);
            if (refuse.has(args.model)) throw new ProviderError('HTTP 403 account refused', { status: 403 });
            return { text: '<nochange>Nothing to change.</nochange>', costUsd: 0.001 };
        },
    };
}
const loop = (llm) => runToolLoop({ prompt: 'is it fine?', existing: { 'index.html': HTML }, llm, rules: 'R', check: async (f) => staticChecks(f), config: loopCfg(), nochange: true });

test('loop: the OpenRouter model skipped (breaker open) means the openai-direct model is asked instead', async () => {
    const llm = loopLlm({ open: new Set(['openai/gpt-5.6-luna']) });
    const out = await loop(llm);
    assert.equal(out.ok, true);
    assert.deepEqual(llm.asked, ['openai-direct/gpt-5.6-luna']);
    assert.equal(out.report.model, 'openai-direct/gpt-5.6-luna');
});

test('loop: a 403 account refusal of the loop model switches to the fallback in the same step, at no charge', async () => {
    const llm = loopLlm({ refuse: new Set(['openai/gpt-5.6-luna']) });
    const out = await loop(llm);
    assert.equal(out.ok, true);
    assert.deepEqual(llm.asked, ['openai/gpt-5.6-luna', 'openai-direct/gpt-5.6-luna']);
    assert.equal(out.report.switched, true);
    assert.ok(out.costUsd <= 0.0011);
});

test('loop: with both routes refusing, the loop stops (and the change falls back as before), each asked once', async () => {
    const llm = loopLlm({ refuse: new Set(['openai/gpt-5.6-luna', 'openai-direct/gpt-5.6-luna']) });
    const out = await loop(llm);
    assert.equal(out.ok, false); assert.equal(out.reason, 'provider_error');
    assert.deepEqual(llm.asked, ['openai/gpt-5.6-luna', 'openai-direct/gpt-5.6-luna']);
});
