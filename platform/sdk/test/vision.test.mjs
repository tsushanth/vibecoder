// vibe.ai.see: the optional vibe.ai.vision block (cut out unless AI_VISION_ENABLED, worker/lib/sdkflags.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withSdkFlags, usesVision, visionOn } from '../../../worker/lib/sdkflags.js';

const SRC = fs.readFileSync(fileURLToPath(new URL('../vibe.js', import.meta.url)), 'utf8');
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

function load({ src = SRC, token = 'sess.tok', reply = () => json(200, { text: 'a fern', usage: {} }) } = {}) {
    const calls = [];
    const ctx = {
        location: { hostname: 'garden.vibebuild.cc' },
        fetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization }); return reply(); },
        setTimeout, clearTimeout, AbortController, JSON, Promise, Error, encodeURIComponent, Object, Array, Number, String, Math, URLSearchParams,
        localStorage: { getItem: () => token, setItem() {}, removeItem() {} },
        VIBE_BASE: 'https://proxy.test',
    };
    ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
    return { vibe: ctx.vibe, calls };
}

test('the block is cut out unless switched on or already used, leaving the SDK byte-identical to main', (t) => {
    const off = withSdkFlags(SRC, {});
    assert.ok(!off.includes('vibe.ai.see'));
    assert.ok(withSdkFlags(SRC, { vision: true }).includes('window.vibe.ai.see'));
    let main;
    try { main = execFileSync('git', ['show', 'origin/main:platform/sdk/vibe.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return t.skip('origin/main is not available in this checkout'); }
    if (main.includes('vibe.ai.vision')) return t.skip('main already carries the block');
    assert.equal(off, withSdkFlags(main, {}), 'with the switch off apps ship exactly the SDK they shipped before');
});

test('usesVision and visionOn', () => {
    assert.equal(usesVision({ 'app.js': 'vibe.ai.see(file, "what is this")' }), true);
    assert.equal(usesVision({ 'app.js': 'vibe.ai.ask("x")' }), false);
    assert.equal(usesVision({ 'vibe.js': 'vibe.ai.see' }), false, 'the SDK itself does not count');
    assert.equal(visionOn({ AI_VISION_ENABLED: 'true', VIBE_PROXY_ENABLED: 'true' }), true);
    assert.equal(visionOn({ AI_VISION_ENABLED: 'true' }), false);
    assert.equal(visionOn({ AI_VISION_ENABLED: '1', VIBE_PROXY_ENABLED: 'true' }), false);
});

test('see posts the photo and question to /<app>/ai/vision with the session and resolves the text', async () => {
    const { vibe, calls } = load();
    const text = await vibe.ai.see(PHOTO, 'What plant is this?', { system: 'Short answer', maxTokens: 100 });
    assert.equal(text, 'a fern');
    assert.equal(calls[0].url, 'https://proxy.test/garden/ai/vision');
    assert.equal(calls[0].auth, 'Bearer sess.tok');
    assert.deepEqual(calls[0].body, { image: PHOTO, prompt: 'What plant is this?', system: 'Short answer', maxTokens: 100 });
});

test('signed out: rejects 401 unauthorized without a request', async () => {
    const { vibe, calls } = load({ token: null });
    await assert.rejects(vibe.ai.see(PHOTO, 'x'), (e) => e.status === 401 && e.code === 'unauthorized');
    assert.equal(calls.length, 0);
});

test('bad arguments are refused before any request', async () => {
    const { vibe, calls } = load();
    await assert.rejects(vibe.ai.see(PHOTO, ''), (e) => e.code === 'bad_request');
    await assert.rejects(vibe.ai.see('data:image/gif;base64,R0lG', 'x'), (e) => e.code === 'image_unsupported');
    await assert.rejects(vibe.ai.see(42, 'x'), (e) => e.code === 'bad_request');
    assert.equal(calls.length, 0);
});

test('server errors keep their code and get a short sentence to show', async () => {
    const { vibe } = load({ reply: () => json(429, { error: 'vision_limit_reached', message: 'x' }) });
    await assert.rejects(vibe.ai.see(PHOTO, 'x'), (e) => e.status === 429 && e.code === 'vision_limit_reached' && /used up for today/.test(e.message));
    const off = load({ reply: () => json(503, { error: 'vision_unavailable' }) });
    await assert.rejects(off.vibe.ai.see(PHOTO, 'x'), (e) => e.status === 503 && e.code === 'vision_unavailable');
});
