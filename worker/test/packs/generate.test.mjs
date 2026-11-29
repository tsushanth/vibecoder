import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApp } from '../../lib/generate.js';
import { staticChecks } from '../../lib/checks.js';
import { loadPackHooks, injectHooks, withHooksRules } from '../../lib/packhooks.js';

const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;
const html = (js, body = '<button onclick="go()">Order</button>') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><script src="pack.config.js"></script><script src="hooks.js"></script></head><body>${body}<!--${'x'.repeat(250)}--><script>${js}</script></body></html>`;
// the pilot's failure: a made-up owner number in the code
const BAD = html(`const OWNER = '5599900000000'; function go(){ window.open('https://wa.me/' + OWNER + '?text=hi'); }`);
const FIXED = html(`function go(){ var r = hooks.order.send({ code: 'A1', lang: 'pt-BR', currency: 'BRL', items: [{ name: 'Camiseta', qty: 1, unitMinor: 5000 }] }); if (!r.ok) { document.title = r.message || 'x'; } }`);
const fakeLlm = (replies) => { const calls = []; return { calls, isOpen: () => false, chat: async ({ messages }) => { calls.push(messages); return { text: replies.shift(), costUsd: 0.01 }; } }; };
const run = (llm, packs) => generateApp({ prompt: 'loja com pedidos por whatsapp', llm, models: ['a'], rules: withHooksRules('RULES', packs), check: (f) => staticChecks(f, { packs, packConfig: null }) });

test('flag on: a made-up owner number is sent back to the model, the fixed page passes, and the fix prompt names the problem without the number', async () => {
    const llm = fakeLlm([block('index.html', BAD), block('index.html', FIXED)]);
    const r = await run(llm, true);
    assert.equal(r.ok, true); assert.equal(r.fixes, 1);
    const fixPrompt = llm.calls[1][llm.calls[1].length - 1].content;
    assert.match(fixPrompt, /hooks\.order\.send/);
    assert.doesNotMatch(fixPrompt, /5599900000000/);
    assert.match(llm.calls[0][0].content, /hooks\.order\.send/, 'the rules block reaches the model');
    const shipped = injectHooks(r.files, { hooks: loadPackHooks(), enabled: true });
    assert.equal(shipped['hooks.js'], loadPackHooks());
});

test('flag off: the same page is accepted exactly as before and the rules are untouched', async () => {
    const llm = fakeLlm([block('index.html', BAD)]);
    const r = await run(llm, false);
    assert.equal(r.ok, true); assert.equal(r.fixes, 0);
    assert.equal(llm.calls[0][0].content.includes('hooks.order'), false);
    assert.deepEqual(injectHooks(r.files, { hooks: loadPackHooks(), enabled: false }), r.files);
});

test('edit flow with the flag on: the existing config and hooks.js are not shown to the model and do not fail the check; a wrong-number edit does', async () => {
    const { splitPlatformFiles } = await import('../../lib/packhooks.js');
    const { renderPackConfig } = await import('../../lib/packhooks.js');
    const config = { owner: { whatsapp: '+5511912345678' } };
    const existing = { 'index.html': FIXED, 'pack.config.js': renderPackConfig(config), 'hooks.js': loadPackHooks() + '\n/* older */' };
    const split = splitPlatformFiles(existing, { enabled: true });
    const edit = (replies) => generateApp({ prompt: 'make the button blue', kind: 'edit', existing: split.files, llm: fakeLlm(replies), models: ['a'], rules: 'R', check: (f) => staticChecks(f, { packs: true, packConfig: split.config }) });
    const ok = await edit([block('index.html', FIXED.replace('Order', 'Pedir'))]);
    assert.equal(ok.ok, true); assert.equal(ok.fixes, 0);
    assert.equal(Object.keys(ok.files).includes('hooks.js'), false);
    const bad = await edit([block('index.html', BAD), block('index.html', FIXED)]);
    assert.equal(bad.ok, true); assert.equal(bad.fixes, 1);
});
