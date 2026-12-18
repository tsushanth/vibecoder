// Honest payments in the real generator loop: a finding goes through one repair; if it is still there the draft is handed over anyway
// (soft, like the screen check), and a repair that clears it ships clean. No model, no browser (the runtime check is stubbed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApp } from '../../lib/generate.js';
import { fullChecks } from '../../lib/browsercheck.js';
import { findingIds } from '../../lib/payhonest.js';

const HTML = (body) => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body>${body}<!--${'x'.repeat(250)}--></body></html>`;
const MANIFEST = '{"pay":{"catalog":[{"id":"pro","name":"Pro","amountCents":1999,"currency":"usd","mode":"payment"}]}}';
const reply = (body) => `<file path="index.html">\n${HTML(body).replace('<title>', '<script src="vibe.js"></script><title>')}\n</file>\n<file path="vibe.manifest.json">\n${MANIFEST}\n</file>`;
const TRUSTS_URL = '<button onclick="vibe.pay.checkout({item:\'pro\'}).catch(function (e) { alert(e.status === 424 ? \'The app owner still needs to connect Stripe\' : \'Try again\'); })">Buy</button><script>if (new URLSearchParams(location.search).get("vibe_pay") === "success") document.body.innerHTML = "Thanks for your purchase";</script>';
const CONFIRMS = '<button onclick="vibe.pay.checkout({item:\'pro\'}).catch(function (e) { alert(e.status === 424 ? \'The app owner still needs to connect Stripe\' : \'Try again\'); })">Buy</button><script>if (new URLSearchParams(location.search).get("vibe_pay") === "success") vibe.pay.confirm().then(function (r) { if (r.paid) document.body.innerHTML = "Thanks"; else document.body.innerHTML = "We could not confirm a payment"; }).catch(function () {});</script>';
const llm = (texts) => { let i = 0; const seen = []; return { seen, async chat(a) { seen.push(a.messages.at(-1).content); return { text: texts[Math.min(i++, texts.length - 1)], costUsd: 0 }; } }; };
const check = (files) => fullChecks(files, { vibe: true, payHonest: true, runtime: async () => [] });

test('PH13 (the address bar as proof) is sent back once; a repair that calls confirm ships clean', async () => {
    const l = llm([reply(TRUSTS_URL), reply(CONFIRMS)]);
    const r = await generateApp({ prompt: 'a shop', llm: l, models: ['m1'], rules: 'R', check });
    assert.equal(r.ok, true); assert.equal(r.fixes, 1);
    assert.ok(l.seen[1].includes('[PH13]'), 'the repair prompt names the finding');
    assert.ok(r.files['index.html'].includes('vibe.pay.confirm'));
    assert.equal(r.unresolved, undefined);
});

test('a finding that survives the repair never costs the creator the app: the draft ships with the finding left as unresolved', async () => {
    const r = await generateApp({ prompt: 'a shop', llm: llm([reply(TRUSTS_URL), reply(TRUSTS_URL)]), models: ['m1'], rules: 'R', check });
    assert.equal(r.ok, true);
    assert.deepEqual(findingIds(r.unresolved || []), ['PH13']);
});
