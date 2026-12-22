// Photo questions in generated apps (vibe.ai.see): rules, SDK block, static check and the browser-check fake. Off unless AI_VISION_ENABLED.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectSdk, loadVibeSdk, withVibeRules, VIBE_VISION_RULES, visionProblems, VISION_AUTH_PROBLEM, vibeProblems } from '../../lib/vibe.js';
import { installFake } from '../../lib/vibeFake.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SDK = loadVibeSdk();

test('worker/assets/vibe.js is byte-identical to platform/sdk/vibe.js', () => {
    assert.equal(SDK, fs.readFileSync(path.join(ROOT, 'platform', 'sdk', 'vibe.js'), 'utf8'));
});

test('platform/vibe-proxy/refimage.js is byte-identical to worker/lib/refimage.js (one picture cleaner)', () => {
    assert.ok(fs.readFileSync(path.join(ROOT, 'platform', 'vibe-proxy', 'refimage.js')).equals(fs.readFileSync(path.join(ROOT, 'worker', 'lib', 'refimage.js'))), 're-copy worker/lib/refimage.js to platform/vibe-proxy/refimage.js');
});

test('rules: absent while off, present when on', () => {
    assert.ok(!withVibeRules('BASE', true, { vision: false }).includes('vibe.ai.see'));
    assert.ok(withVibeRules('BASE', true, { vision: true }).includes(VIBE_VISION_RULES));
    assert.ok(!withVibeRules('BASE', false, { vision: true }).includes('vibe.ai.see'), 'never without the proxy');
    for (const must of ['signed-in', 'not saved', 'textContent', 'vision_limit_reached', 'identifies a person'.slice(0, 10)]) assert.ok(VIBE_VISION_RULES.includes(must), must);
});

test('injectSdk: the see block only when on or when the app already calls it', () => {
    const files = { 'index.html': '<script src="vibe.js"></script>', 'app.js': 'vibe.ai.ask("hi")' };
    assert.ok(!injectSdk(files, { sdk: SDK, enabled: true, vision: false })['vibe.js'].includes('vibe.ai.see'));
    assert.ok(injectSdk(files, { sdk: SDK, enabled: true, vision: true })['vibe.js'].includes('window.vibe.ai.see'));
    const uses = { ...files, 'app.js': 'vibe.auth.user(); vibe.ai.see(f, "what plant")' };
    assert.ok(injectSdk(uses, { sdk: SDK, enabled: true, vision: false })['vibe.js'].includes('window.vibe.ai.see'), 'an app that calls it keeps it');
});

test('static check: vibe.ai.see without vibe.auth is sent back', () => {
    assert.deepEqual(visionProblems({ 'app.js': 'vibe.ai.see(f, "q")' }), [VISION_AUTH_PROBLEM]);
    assert.deepEqual(visionProblems({ 'app.js': 'await vibe.auth.ready; vibe.ai.see(f, "q")' }), []);
    assert.deepEqual(visionProblems({ 'app.js': 'vibe.ai.ask("q")' }), []);
    assert.ok(vibeProblems({ 'index.html': '<script src="vibe.js"></script>', 'app.js': 'vibe.ai.see(f, "q")' }, { enabled: true }).includes(VISION_AUTH_PROBLEM));
});

test('browser-check fake: a fixed answer for a signed-in person, 401 signed out, never a network call', async () => {
    const w = { vibe: { ai: { see: () => { throw new Error('real SDK must not run'); } } } };
    installFake(w);
    assert.equal(await w.vibe.ai.see({}, 'what plant'), 'Sample answer about the photo (check run).');
    const out = { __vbSignedOut: true, vibe: { ai: { see() {} } } };
    installFake(out);
    await assert.rejects(out.vibe.ai.see({}, 'q'), (e) => e.status === 401);
    const none = { vibe: {} };
    installFake(none);
    assert.equal(none.vibe.ai, undefined, 'no see is added to an SDK without it');
});
