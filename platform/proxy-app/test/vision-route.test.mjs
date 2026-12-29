import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHandler, ROUTE } from '../server.js';
import { createAdmin } from '../admin.js';
import { loadConfig } from '../config.js';
import { createLimiter, memoryStore } from '../../vibe-proxy/limits.js';
import { createMeter } from '../../vibe-proxy/meter.js';

const BUILD_KEY = 'sk-or-v1-BUILDKEYFORTESTS0123456789abcdef';
const VISION_KEY = 'sk-or-v1-VISIONKEYFORTESTS0123456789abcd';
const PLANT = fs.readFileSync(fileURLToPath(new URL('../../vibe-proxy/test/fixtures/plant.jpg', import.meta.url)));
const PHOTO = `data:image/jpeg;base64,${PLANT.toString('base64')}`;

async function boot({ vision } = {}) {
    const store = memoryStore();
    const mk = (cfg) => createLimiter({ store, ...cfg });
    const upstream = [];
    const fetchImpl = async (url, init) => {
        upstream.push({ url: String(url), auth: new Headers(init.headers).get('authorization') });
        return new Response(JSON.stringify({ choices: [{ message: { content: 'a fern' } }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.0004 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const handler = createHandler({
        appStore: { get: async (id) => (id === 'app1' ? { enabled: true, domains: [] } : null) },
        secretStore: { get: async () => undefined },
        limiter: mk({ perIpPerMin: 100, perAppPerMin: 100, dailyCalls: 1000, dailySpendMicros: 50_000 }),
        globalAiLimiter: mk({ perIpPerMin: 1e9, perAppPerMin: 1e9, dailyCalls: 1e9, dailySpendMicros: 2_000_000 }),
        meter: createMeter({ sink: async () => {} }), fetchImpl, resolve: async () => ['93.184.216.34'],
        openRouterKey: BUILD_KEY, log: () => {}, baseDomain: 'vibebuild.cc', limiterStore: store,
        authService: { verifySession: async ({ token }) => (token === 'tok' ? { ok: true, user: { id: 'u1' } } : { ok: false }) },
        vision,
    });
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const call = (path, { body, headers = {} } = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': '7.7.7.7', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { call, upstream, close: () => server.close() };
}

test('the route is /<app>/ai/vision and does not swallow /<app>/ai', () => {
    assert.deepEqual(ROUTE.exec('/app1/ai/vision').slice(1), ['app1', 'ai/vision']);
    assert.deepEqual(ROUTE.exec('/app1/ai').slice(1), ['app1', 'ai']);
    assert.equal(ROUTE.exec('/app1/ai/other'), null);
});

test('off by default: 503 vision_unavailable with a message, before the body is read', async () => {
    const s = await boot();
    const r = await s.call('/app1/ai/vision', { body: 'x'.repeat(1_400_000), headers: { authorization: 'Bearer tok' } });
    assert.equal(r.status, 503);
    const j = await r.json();
    assert.equal(j.error, 'vision_unavailable');
    assert.ok(j.message);
    assert.equal(s.upstream.length, 0);
    s.close();
});

test('on with its own key: a signed-in user gets an answer, sent with the vision key and never the build key', async () => {
    const s = await boot({ vision: { enabled: true, apiKey: VISION_KEY } });
    const r = await s.call('/app1/ai/vision', { body: { image: PHOTO, prompt: 'what is this' }, headers: { authorization: 'Bearer tok' } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).text, 'a fern');
    assert.equal(s.upstream[0].auth, `Bearer ${VISION_KEY}`);
    s.close();
});

test('on: a signed-out visitor is refused, a body over the vision limit is 413, and /ai still works', async () => {
    const s = await boot({ vision: { enabled: true, apiKey: VISION_KEY } });
    assert.equal((await s.call('/app1/ai/vision', { body: { image: PHOTO, prompt: 'x' } })).status, 401);
    assert.equal((await s.call('/app1/ai/vision', { body: 'x'.repeat(1_600_000), headers: { authorization: 'Bearer tok' } })).status, 413);
    const ai = await s.call('/app1/ai', { body: { messages: [{ role: 'user', content: 'hi' }] } });
    assert.equal(ai.status, 200);
    assert.equal(s.upstream.at(-1).auth, `Bearer ${BUILD_KEY}`);
    s.close();
});

test('on without a key stays unavailable', async () => {
    const s = await boot({ vision: { enabled: true, apiKey: null } });
    assert.equal((await s.call('/app1/ai/vision', { body: { image: PHOTO, prompt: 'x' }, headers: { authorization: 'Bearer tok' } })).status, 503);
    s.close();
});

const BASE_ENV = { DATABASE_URL: 'postgres://x', VIBE_MASTER_KEY: 'a'.repeat(64), OPENROUTER_API_KEY: BUILD_KEY, BASE_DOMAIN: 'vibebuild.cc', PROXY_ADMIN_TOKEN: 't'.repeat(40) };

test('config: off unless AI_VISION_ENABLED is exactly "true"; key read from OPENROUTER_VISION_API_KEY and never printed', () => {
    assert.equal(loadConfig(BASE_ENV).vision.enabled, false);
    assert.equal(loadConfig({ ...BASE_ENV, AI_VISION_ENABLED: '1' }).vision.enabled, false);
    const c = loadConfig({ ...BASE_ENV, AI_VISION_ENABLED: 'true', OPENROUTER_VISION_API_KEY: VISION_KEY });
    assert.equal(c.vision.enabled, true);
    assert.equal(c.secrets.visionKey, VISION_KEY);
    assert.equal(c.vision.dailyMicros, 2_000_000);
    assert.deepEqual(c.vision.onlyApps, []);
    assert.deepEqual(loadConfig({ ...BASE_ENV, AI_VISION_ONLY_APPS: ' a1, b2 ,' }).vision.onlyApps, ['a1', 'b2']);
    assert.ok(!JSON.stringify(c).includes(VISION_KEY));
});

test('config: without OPENROUTER_VISION_API_KEY vision falls back to the shared OPENROUTER_API_KEY', () => {
    const c = loadConfig({ ...BASE_ENV, AI_VISION_ENABLED: 'true' });
    assert.equal(c.secrets.visionKey, BUILD_KEY);
    assert.equal(c.vision.keySource, 'OPENROUTER_API_KEY');
    assert.equal(loadConfig({ ...BASE_ENV, OPENROUTER_VISION_API_KEY: VISION_KEY }).vision.keySource, 'OPENROUTER_VISION_API_KEY');
    assert.ok(!JSON.stringify(c).includes(BUILD_KEY), 'the key is never in the printable config');
});

test('config: the daily cap can be lowered, and raising it past $5 fails with the setting name', () => {
    assert.equal(loadConfig({ ...BASE_ENV, AI_VISION_DAILY_MICROS: '250000' }).vision.dailyMicros, 250_000);
    assert.throws(() => loadConfig({ ...BASE_ENV, AI_VISION_DAILY_MICROS: '6000000' }), /AI_VISION_DAILY_MICROS/);
});

test('admin: GET /admin/ai-vision/stats needs the admin token and returns counts only', async () => {
    const store = memoryStore();
    const admin = createAdmin({ token: 'x'.repeat(40), limiterStore: store, baseDomain: 'vibebuild.cc', visionStats: async (day) => ({ day, calls: 3 }) });
    const q = (auth, day) => admin({ method: 'GET', pathname: '/admin/ai-vision/stats', query: new URLSearchParams(day ? { day } : {}), headers: auth ? { authorization: `Bearer ${auth}` } : {}, ip: '1.1.1.1', readBody: async () => ({ value: {} }) });
    assert.equal((await q(null)).status, 401);
    const ok = await q('x'.repeat(40), '2026-12-22');
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { day: '2026-12-22', calls: 3 });
    assert.equal((await q('x'.repeat(40), 'nope')).status, 400);
});
