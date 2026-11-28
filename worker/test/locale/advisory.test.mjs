import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApp } from '../../lib/generate.js';
import { staticChecks } from '../../lib/checks.js';

const HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="out">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('out').textContent='ok'}</script></body></html>`;
const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;
const fakeLlm = (replies) => {
    const calls = [];
    return { calls, isOpen: () => false, async chat({ messages }) { calls.push(messages.map((m) => m.content)); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0 }; } };
};
const base = { prompt: 'p', models: ['m'], rules: 'r', maxFixPasses: 1 };

test('without advisories nothing changes: one call', async () => {
    const llm = fakeLlm([block('index.html', HTML)]);
    const r = await generateApp({ ...base, llm });
    assert.equal(r.ok, true);
    assert.equal(llm.calls.length, 1);
});

test('an advisory buys one fix pass, and the fixed app is used when it still passes the hard checks', async () => {
    const llm = fakeLlm([block('index.html', HTML), block('index.html', HTML + '<!--fixed-->')]);
    const check = (files) => ({ ok: true, problems: [], advisories: /fixed/.test(files['index.html']) ? [] : ['owner number is missing'] });
    const r = await generateApp({ ...base, llm, check });
    assert.equal(r.ok, true);
    assert.equal(llm.calls.length, 2);
    assert.match(r.files['index.html'], /fixed/);
    assert.match(llm.calls[1].at(-1), /owner number is missing/);
});

test('if the fix pass breaks a hard check, the first (working) draft is kept and the build still succeeds', async () => {
    const llm = fakeLlm([block('index.html', HTML), block('index.html', '<p>broken</p>')]);
    const check = (files) => (files['index.html'] === HTML ? { ok: true, problems: [], advisories: ['soft problem'] } : { ok: false, problems: ['no usable index.html'] });
    const r = await generateApp({ ...base, llm, check });
    assert.equal(r.ok, true);
    assert.equal(r.files['index.html'], HTML);
    assert.equal(llm.calls.length, 2);
});

test('if the fix pass call itself fails, the first draft is kept', async () => {
    let n = 0;
    const llm = { isOpen: () => false, async chat() { if (n++) throw new Error('provider down'); return { text: block('index.html', HTML), costUsd: 0 }; } };
    const check = () => ({ ok: true, problems: [], advisories: ['soft problem'] });
    const r = await generateApp({ ...base, llm, check });
    assert.equal(r.ok, true);
});

test('advisories are not chased when the fix budget is zero', async () => {
    const llm = fakeLlm([block('index.html', HTML)]);
    const r = await generateApp({ ...base, llm, maxFixPasses: 0, check: () => ({ ok: true, problems: [], advisories: ['x'] }) });
    assert.equal(r.ok, true);
    assert.equal(llm.calls.length, 1);
});

test('repair runs on the final files only', async () => {
    const llm = fakeLlm([block('index.html', HTML)]);
    const r = await generateApp({ ...base, llm, repair: (files) => ({ ...files, 'index.html': files['index.html'] + '<!--r-->' }) });
    assert.match(r.files['index.html'], /<!--r-->$/);
});

test('staticChecks passes the locale option to the locale checks and reports advisories without failing the build', () => {
    const none = staticChecks({ 'index.html': HTML.replace('<html>', '<html lang="en">') }, { locale: { prompt: 'p' } });
    assert.equal(none.ok, true);
    assert.deepEqual(none.advisories ?? [], []);
});

// ---- review of PR 172, item 5: the second draft is kept only when it is no worse ----
const countingCheck = (files) => {
    const n = (files['index.html'].match(/<!--adv/g) || []).length; // the draft's own number of advisories
    return { ok: true, problems: [], advisories: Array.from({ length: n }, (_, i) => `problem ${i}`) };
};

test('a second draft with MORE advisories is dropped, the first is kept, and the attempt says so', async () => {
    const first = HTML + '<!--adv-->';
    const llm = fakeLlm([block('index.html', first), block('index.html', HTML + '<!--adv--><!--adv-->')]);
    const r = await generateApp({ ...base, llm, check: countingCheck });
    assert.equal(r.ok, true);
    assert.equal(r.files['index.html'], first);
    assert.equal(r.attempts.at(-1).advisoryPass, 'kept_first');
    assert.equal(r.attempts.at(-1).advisories, 1);
});

test('a second draft with fewer advisories is used; on a tie the first draft is kept (a full rewrite for no gain)', async () => {
    const fewer = await generateApp({ ...base, llm: fakeLlm([block('index.html', HTML + '<!--adv--><!--adv-->'), block('index.html', HTML + '<!--adv-->')]), check: countingCheck });
    assert.match(fewer.files['index.html'], /<!--adv-->$/);
    assert.equal(fewer.attempts.at(-1).advisoryPass, 'kept_second');
    const firstDraft = HTML + '<!--adv-->';
    const tie = await generateApp({ ...base, llm: fakeLlm([block('index.html', firstDraft), block('index.html', HTML + '<!--adv--><!--x-->')]), check: countingCheck });
    assert.equal(tie.files['index.html'], firstDraft);
    assert.equal(tie.attempts.at(-1).advisoryPass, 'kept_first');
});

test('a hard-check fix pass and an advisory pass are told apart in the attempts', async () => {
    const llm = fakeLlm([block('index.html', HTML)]);
    const r = await generateApp({ ...base, llm, check: () => ({ ok: true, problems: [], advisories: [] }) });
    assert.equal(r.attempts[0].advisoryPass, undefined);
});
