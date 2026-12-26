// The direct OpenAI route (25 Dec 2026): luna via OpenRouter -> the same luna from api.openai.com -> deepseek -> kimi.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenRouterClient, OpenAIDirectClient, ModelRouter, openAiCostUsd, ProviderError } from '../../lib/llm.js';
import { generateApp } from '../../lib/generate.js';
import { visionModelSet } from '../../lib/refimage.js';

const GOOD_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="out">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('out').textContent='ok'}</script></body></html>`;
const reply = `<file path="index.html">\n${GOOD_HTML}\n</file>`;
const TOS = { error: { message: 'The request is prohibited due to a violation of provider Terms Of Service.' } };
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const okOpenRouter = (text) => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { cost: 0.01, prompt_tokens: 100, completion_tokens: 50 } });
const okOpenAI = (text) => ({ model: 'gpt-5.6-luna', choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10000, completion_tokens: 5000, prompt_tokens_details: { cached_tokens: 2000 }, completion_tokens_details: { reasoning_tokens: 100 } } });

function setup({ openrouter, openai, clock = { t: 1_000_000 } } = {}) {
    const calls = [];
    const fetchImpl = async (url, o) => {
        const body = JSON.parse(o.body);
        const host = url.startsWith('https://api.openai.com') ? 'openai' : 'openrouter';
        calls.push({ host, body, auth: o.headers.Authorization });
        return (host === 'openai' ? openai : openrouter)(body);
    };
    const common = { fetchImpl, sleep: async () => {}, now: () => clock.t };
    const or = new OpenRouterClient({ apiKey: 'or-key', dailyBudgetUsd: 5, ...common });
    const oa = new OpenAIDirectClient({ apiKey: 'oa-key', dailyBudgetUsd: 5, ledger: or.ledger, ...common });
    const lines = [];
    const router = new ModelRouter({ openrouter: or, openai: oa, onCall: (f) => lines.push(f), now: () => clock.t });
    return { router, calls, lines, or, oa, clock };
}
const MODELS = ['openai/gpt-5.6-luna', 'openai-direct/gpt-5.6-luna', 'deepseek/deepseek-v4-pro', 'moonshotai/kimi-k2.7-code'];

test('OpenRouter ToS 403 -> the same luna direct from OpenAI builds the app; the OpenRouter route is skipped for an hour, not the direct one', async () => {
    const s = setup({ openrouter: (b) => (b.model.startsWith('openai/') ? res(403, TOS) : res(200, okOpenRouter(reply))), openai: () => res(200, okOpenAI(reply)) });
    const r = await generateApp({ prompt: 'a counter', llm: s.router.view({ fields: { requestId: 'r1' } }), models: MODELS });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'openai-direct/gpt-5.6-luna');
    assert.deepEqual(s.calls.map((c) => c.host), ['openrouter', 'openai']);
    assert.equal(s.calls[1].auth, 'Bearer oa-key');
    assert.equal(s.calls[1].body.model, 'gpt-5.6-luna');
    assert.equal(s.router.isOpen('openai/gpt-5.6-luna'), true);
    assert.equal(s.router.isOpen('openai-direct/gpt-5.6-luna'), false);
    s.clock.t += 59 * 60 * 1000;
    assert.equal(s.router.isOpen('openai/gpt-5.6-luna'), true);
    s.clock.t += 2 * 60 * 1000;
    assert.equal(s.router.isOpen('openai/gpt-5.6-luna'), false, 'OpenRouter luna is tried again after the hour');
    // one line per call: route, model, cost, tokens; never messages
    assert.equal(s.lines.length, 2);
    assert.deepEqual([s.lines[0].route, s.lines[0].ok, s.lines[0].status], ['openrouter', false, 403]);
    assert.equal(s.lines[1].route, 'openai');
    assert.equal(s.lines[1].model, 'gpt-5.6-luna');
    assert.equal(s.lines[1].requestId, 'r1');
    assert.equal(s.lines[1].promptTokens, 10000);
    assert.equal(s.lines[1].completionTokens, 5000);
    assert.equal(s.lines[1].cachedTokens, 2000);
    assert.ok(Math.abs(s.lines[1].costUsd - 0.007640) < 1e-9, String(s.lines[1].costUsd)); // 8000*0.2 + 2000*0.02 + 5000*1.2 per M
    for (const l of s.lines) assert.ok(!JSON.stringify(l).includes('counter'), 'no prompt text in the log line');
    assert.ok(Math.abs(r.costUsd - 0.00764) < 1e-9);
});

test('the direct request carries only what OpenAI luna takes: no temperature, max_completion_tokens, reasoning_effort, no OpenRouter fields', async () => {
    const s = setup({ openrouter: () => res(500, {}), openai: () => res(200, okOpenAI('ok')) });
    await s.router.chat({ model: 'openai-direct/gpt-5.6-luna', messages: [{ role: 'user', content: 'hi' }], maxTokens: 300, temperature: 0.4, extra: { reasoning: { effort: 'low', exclude: true }, provider: { max_price: { prompt: 1 } } } });
    const b = s.calls[0].body;
    assert.deepEqual(Object.keys(b).sort(), ['max_completion_tokens', 'messages', 'model', 'reasoning_effort']);
    assert.equal(b.max_completion_tokens, 300);
    assert.equal(b.reasoning_effort, 'low');
});

test('a picture goes to the direct route in the same message shape, and the direct model is in the default vision set', async () => {
    assert.ok(visionModelSet({}).has('openai-direct/gpt-5.6-luna'));
    const s = setup({ openrouter: () => res(403, TOS), openai: () => res(200, okOpenAI(reply)) });
    const image = { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', mime: 'image/png', bytes: 8 };
    const r = await generateApp({ prompt: 'like this', llm: s.router.view(), models: MODELS, image, visionModels: visionModelSet({}) });
    assert.equal(r.ok, true);
    assert.equal(r.imageUsed, true);
    const content = s.calls[1].body.messages.at(-1).content;
    assert.ok(Array.isArray(content) && content.some((p) => p.type === 'image_url'));
});

test('without a direct key the route counts as open and the order is the old one (luna -> deepseek)', async () => {
    const s = setup({ openrouter: (b) => (b.model.startsWith('openai/') ? res(403, TOS) : res(200, okOpenRouter(reply))), openai: () => { throw new Error('must not be called'); } });
    const router = new ModelRouter({ openrouter: s.or, openai: null });
    assert.equal(router.isOpen('openai-direct/gpt-5.6-luna'), true);
    const r = await generateApp({ prompt: 'x', llm: router.view(), models: MODELS });
    assert.equal(r.model, 'deepseek/deepseek-v4-pro');
    assert.ok(r.attempts.some((a) => a.model === 'openai-direct/gpt-5.6-luna' && a.skipped));
});

test('the direct route failing for money or a bad key is skipped for an hour; deepseek builds', async () => {
    for (const [status, body] of [[429, { error: { code: 'insufficient_quota' } }], [401, { error: { message: 'Incorrect API key' } }]]) {
        const s = setup({ openrouter: (b) => (b.model.startsWith('openai/') ? res(403, TOS) : res(200, okOpenRouter(reply))), openai: () => res(status, body) });
        const r = await generateApp({ prompt: 'x', llm: s.router.view(), models: MODELS });
        assert.equal(r.model, 'deepseek/deepseek-v4-pro');
        assert.equal(s.router.isOpen('openai-direct/gpt-5.6-luna'), true, `HTTP ${status}`);
        assert.equal(s.calls.filter((c) => c.host === 'openai').length, 1, 'no retries on a refusal: ' + JSON.stringify(s.calls.map((c) => [c.host, c.body.model])));
    }
});

test('skip-openrouter test flag: that build goes straight to the direct route; production state is untouched', async () => {
    const s = setup({ openrouter: (b) => res(200, okOpenRouter(reply)), openai: () => res(200, okOpenAI(reply)) });
    const view = s.router.view({ skip: (m) => m.startsWith('openai/') });
    const r = await generateApp({ prompt: 'x', llm: view, models: MODELS });
    assert.equal(r.model, 'openai-direct/gpt-5.6-luna');
    assert.deepEqual(s.calls.map((c) => c.host), ['openai']);
    assert.equal(s.router.isOpen('openai/gpt-5.6-luna'), false, 'the shared OpenRouter breaker is not opened by the test');
    await assert.rejects(view.chat({ model: 'openai/gpt-5.6-luna', messages: [] }), ProviderError);
});

test('one daily budget across both routes', async () => {
    const s = setup({ openrouter: () => res(200, okOpenRouter('a')), openai: () => res(200, okOpenAI('b')) });
    await s.router.chat({ model: 'openai/gpt-5.6-luna', messages: [] });
    await s.router.chat({ model: 'openai-direct/gpt-5.6-luna', messages: [] });
    assert.ok(Math.abs(s.or.spentToday - (0.01 + 0.00764)) < 1e-9);
    assert.equal(s.router.spentToday, s.oa.spentToday);
    s.or.spentToday = 6;
    await assert.rejects(s.router.chat({ model: 'openai-direct/gpt-5.6-luna', messages: [] }), /daily budget/);
});

test('openAiCostUsd: standard tier, cached input, long prompts, unknown model', () => {
    assert.ok(Math.abs(openAiCostUsd('gpt-5.6-luna', { prompt_tokens: 200000, completion_tokens: 1e6 }) - 1.24) < 1e-9);
    assert.ok(Math.abs(openAiCostUsd('gpt-5.6-luna', { prompt_tokens: 300000, completion_tokens: 0 }) - 0.12) < 1e-9);
    assert.equal(openAiCostUsd('gpt-unknown', { prompt_tokens: 1e6 }), 0);
});
