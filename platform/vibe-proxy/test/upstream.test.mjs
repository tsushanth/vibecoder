// The direct OpenAI step (25 Dec 2026): OpenRouter luna -> luna from api.openai.com -> Claude Haiku 5.5, for vibe.ai and vibe.ai.see.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { aiChat } from '../ai.js';
import { createVision } from '../vision.js';
import { createLimiter, memoryStore } from '../limits.js';
import { createMeter } from '../meter.js';
import { createRefusalGate, ACCOUNT_REFUSAL_MS } from '../refusal.js';
import { openAiCostMicros, upstreamSteps } from '../upstream.js';

const OR_KEY = 'sk-or-v1-FAKEKEYFORTESTSONLY0123456789';
const OA_KEY = 'oa-direct-FAKEKEYFORTESTS';
const TOS = JSON.stringify({ error: { message: 'The request is prohibited due to a violation of provider Terms Of Service.' } });
const PLANT = fs.readFileSync(fileURLToPath(new URL('./fixtures/plant.jpg', import.meta.url)));
const PHOTO = `data:image/jpeg;base64,${PLANT.toString('base64')}`;
const OA_REPLY = (text) => JSON.stringify({ model: 'gpt-5.6-luna', choices: [{ message: { content: text } }], usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } } });
const OR_REPLY = (text) => JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00001 } });

function fake({ openrouter, openai }) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        const host = String(url).startsWith('https://api.openai.com/') ? 'openai' : 'openrouter';
        calls.push({ host, body, auth: new Headers(init.headers).get('authorization') });
        const [status, text] = await (host === 'openai' ? openai : openrouter)(body);
        return new Response(text, { status, headers: { 'content-type': 'application/json' } });
    };
    return { calls, fetchImpl };
}
function aiRig(f, o = {}) {
    let t = Date.UTC(2026, 11, 25, 12, 0, 0);
    const now = () => t;
    const limiter = createLimiter({ store: memoryStore({ now }), now, perIpPerMin: 100, perAppPerMin: 100, dailyCalls: 1000, dailySpendMicros: 100000 });
    const meter = createMeter({ sink: async () => {}, now });
    const logs = [];
    const gate = o.gate || createRefusalGate({ now });
    const run = (extra = {}) => aiChat({ req: { messages: [{ role: 'user', content: 'hi' }], temperature: 0.7 }, appId: 'app1', ip: '1.1.1.1', apiKey: OR_KEY, directKey: OA_KEY, fetchImpl: f.fetchImpl, limiter, meter, refusals: gate, log: (l) => logs.push(JSON.parse(l)), ...extra });
    return { run, logs, gate, tick: (ms) => { t += ms; } };
}

test('steps: OpenRouter luna, then luna direct (only with a direct key, only for openai/*), then the fallback', () => {
    const a = upstreamSteps({ model: 'openai/gpt-5.6-luna', fallback: 'anthropic/claude-haiku-5.5', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k', directKey: 'd' });
    assert.deepEqual(a.map((s) => [s.id, s.route]), [['openai/gpt-5.6-luna', 'openrouter'], ['openai-direct/gpt-5.6-luna', 'openai'], ['anthropic/claude-haiku-5.5', 'openrouter']]);
    const b = upstreamSteps({ model: 'openai/gpt-5.6-luna', fallback: 'anthropic/claude-haiku-5.5', baseUrl: 'x', apiKey: 'k', directKey: null });
    assert.deepEqual(b.map((s) => s.id), ['openai/gpt-5.6-luna', 'anthropic/claude-haiku-5.5']);
    const c = upstreamSteps({ model: 'anthropic/claude-haiku-5.5', fallback: '', baseUrl: 'x', apiKey: 'k', directKey: 'd' });
    assert.deepEqual(c.map((s) => s.id), ['anthropic/claude-haiku-5.5']);
});

test('vibe.ai: OpenRouter refuses luna -> luna direct answers before Haiku; route, model, cost and tokens logged; OpenRouter skipped for an hour', async () => {
    const f = fake({ openrouter: (b) => (b.model.startsWith('openai/') ? [403, TOS] : [200, OR_REPLY('haiku')]), openai: () => [200, OA_REPLY('direct')] });
    const s = aiRig(f);
    const r = await s.run();
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).text, 'direct');
    assert.deepEqual(f.calls.map((c) => c.host), ['openrouter', 'openai']);
    assert.equal(f.calls[1].auth, `Bearer ${OA_KEY}`);
    assert.deepEqual(f.calls[1].body, { model: 'gpt-5.6-luna', messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 800, reasoning_effort: 'low' });
    const served = s.logs.find((l) => l.event === 'ai_served');
    assert.deepEqual([served.route, served.model, served.costMicros, served.promptTokens, served.completionTokens], ['openai', 'openai-direct/gpt-5.6-luna', 320, 1000, 100]);
    assert.ok(!JSON.stringify(s.logs).includes('"hi"'), 'no message text in the logs');
    f.calls.length = 0;
    await s.run();
    assert.deepEqual(f.calls.map((c) => c.host), ['openai'], 'OpenRouter luna skipped while refused');
    s.tick(ACCOUNT_REFUSAL_MS + 1);
    f.calls.length = 0;
    await s.run();
    assert.equal(f.calls[0].host, 'openrouter', 'tried again after the hour');
});

test('vibe.ai: the direct step failing (no credit, server error, network) falls through to Haiku; no credit skips it for an hour', async () => {
    for (const [mode, refused] of [['quota', true], ['500', false], ['net', false]]) {
        const f = fake({ openrouter: (b) => (b.model.startsWith('openai/') ? [403, TOS] : [200, OR_REPLY('haiku')]), openai: () => {
            if (mode === 'net') throw new TypeError('fetch failed');
            return mode === 'quota' ? [429, JSON.stringify({ error: { code: 'insufficient_quota' } })] : [500, '{}'];
        } });
        const s = aiRig(f);
        const r = await s.run();
        assert.equal(r.status, 200, mode);
        assert.equal(JSON.parse(r.body).text, 'haiku', mode);
        assert.equal(s.gate.skipped('openai-direct/gpt-5.6-luna'), refused, mode);
    }
});

test('vibe.ai: without a direct key nothing changes (luna -> Haiku)', async () => {
    const f = fake({ openrouter: (b) => (b.model.startsWith('openai/') ? [403, TOS] : [200, OR_REPLY('haiku')]), openai: () => { throw new Error('must not be called'); } });
    const s = aiRig(f);
    const r = await s.run({ directKey: null });
    assert.equal(JSON.parse(r.body).text, 'haiku');
    assert.deepEqual(f.calls.map((c) => c.host), ['openrouter', 'openrouter']);
});

test('vibe.ai.see: the photo goes to luna direct with the picture when OpenRouter refuses luna; cost booked from the tokens', async () => {
    let t = Date.UTC(2026, 11, 25, 12, 0, 0);
    const now = () => t;
    const store = memoryStore({ now });
    const appLimiter = createLimiter({ store, now, perIpPerMin: 1000, perAppPerMin: 1000, dailyCalls: 100000, dailySpendMicros: 1_000_000 });
    const spends = [];
    const aiLimiter = { check: (a) => appLimiter.check(a), recordSpend: async (a) => { spends.push(a); return appLimiter.recordSpend(a); } };
    const logs = [];
    const f = fake({ openrouter: (b) => (b.model.startsWith('openai/') ? [403, TOS] : [200, OR_REPLY('haiku')]), openai: () => [200, OA_REPLY('A succulent.')] });
    const vision = createVision({ enabled: true, apiKey: OR_KEY, directKey: OA_KEY, store, auth: { verifySession: async () => ({ ok: true, user: { id: 'u1' } }) }, aiLimiter, meter: createMeter({ sink: async () => {}, now }), fetchImpl: f.fetchImpl, log: (l) => logs.push(JSON.parse(l)), now, refusals: createRefusalGate({ now }) });
    const r = await vision.handle({ req: { image: PHOTO, prompt: 'What plant is this?' }, appId: 'app1', ip: '1.1.1.1', bearer: 'good' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).text, 'A succulent.');
    const direct = f.calls.find((c) => c.host === 'openai');
    assert.equal(direct.body.model, 'gpt-5.6-luna');
    assert.ok(direct.body.messages.at(-1).content.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/jpeg;base64,')));
    assert.equal(direct.body.temperature, undefined);
    assert.deepEqual(spends.map((x) => x.micros), [320]);
    const served = logs.find((l) => l.event === 'ai_served');
    assert.deepEqual([served.route, served.model], ['openai', 'openai-direct/gpt-5.6-luna']);
    assert.equal((await vision.stats()).directKeyPresent, true);
});

test('openAiCostMicros: standard tier, cached input, long prompts, unknown model', () => {
    assert.equal(openAiCostMicros('gpt-5.6-luna', { prompt_tokens: 1000, completion_tokens: 100 }), 320);
    assert.equal(openAiCostMicros('gpt-5.6-luna', { prompt_tokens: 1000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 1000 } }), 20);
    assert.equal(openAiCostMicros('gpt-5.6-luna', { prompt_tokens: 300000, completion_tokens: 0 }), 120000);
    assert.equal(openAiCostMicros('gpt-x', { prompt_tokens: 1000 }), 0);
});
