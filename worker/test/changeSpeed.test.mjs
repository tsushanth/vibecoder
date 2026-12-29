// Change speed (lib/speed.js): a change may be asked with less reasoning (CHANGE_EFFORT on the API), and every change reports where
// its model time went. No model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApp } from '../lib/generate.js';
import { changeEffort, speedSummary } from '../lib/speed.js';
import { ModelRouter } from '../lib/llm.js';

const HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body><button id="b">go</button><p id="o">x</p><script>document.getElementById('b').onclick=function(){document.getElementById('o').textContent='ok'}</script></body></html>`;
const edit = (find, replace) => `<edit path="index.html">\n<find>\n${find}\n</find>\n<replace>\n${replace}\n</replace>\n</edit>`;
const fakeLlm = (replies) => {
    const calls = [];
    return { calls, isOpen: () => false, chat: async (args) => { calls.push(args); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0 }; } };
};

test('only low and medium are accepted as a change effort', () => {
    assert.equal(changeEffort('low'), 'low'); assert.equal(changeEffort('medium'), 'medium');
    for (const v of ['high', 'minimal', '', null, undefined, 3, 'LOW']) assert.equal(changeEffort(v), null);
});

test('a change asked with an effort sends it on every call, repairs included', async () => {
    const llm = fakeLlm([edit('not in the file', 'y'), `<file path="index.html">\n${HTML.replace('>x<', '>y<')}\n</file>`]); // the edit does not apply: one repair
    const r = await generateApp({ kind: 'tweak', prompt: 'p', existing: { 'index.html': HTML }, rules: 'R', models: ['a'], llm, edits: true, effort: 'low' });
    assert.equal(r.ok, true);
    assert.equal(llm.calls.length, 2);
    for (const c of llm.calls) assert.deepEqual(c.extra, { reasoning: { effort: 'low' } });
});

test('without an effort, and for a new app, the calls are exactly as before', async () => {
    const a = fakeLlm([edit('>x<', '>y<')]);
    await generateApp({ kind: 'tweak', prompt: 'p', existing: { 'index.html': HTML }, rules: 'R', models: ['a'], llm: a, edits: true });
    assert.equal('extra' in a.calls[0], false);
    const b = fakeLlm([`<file path="index.html">\n${HTML}\n</file>`]);
    await generateApp({ kind: 'generate', prompt: 'p', rules: 'R', models: ['a'], llm: b, effort: 'low' });
    assert.equal('extra' in b.calls[0], false, 'a new app keeps the default reasoning');
});

test('the speed summary adds up the calls of one build, counts and milliseconds only', () => {
    assert.deepEqual(speedSummary([]), { calls: 0, failedCalls: 0, modelMs: 0, lastCallMs: 0, promptTokens: 0, completionTokens: 0, reasoningTokens: 0, cachedTokens: 0, stalls: 0 });
    const s = speedSummary([
        { ok: false, ms: 1200.4, error: 'HTTP 403' },
        { ok: true, ms: 30000, promptTokens: 9000, completionTokens: 2500, reasoningTokens: 1800, cachedTokens: 4000 },
        { ok: true, ms: 12000, promptTokens: 12000, completionTokens: 600, reasoningTokens: 200, cachedTokens: 9000 },
    ]);
    assert.deepEqual(s, { calls: 3, failedCalls: 1, modelMs: 43200, lastCallMs: 12000, promptTokens: 21000, completionTokens: 3100, reasoningTokens: 2000, cachedTokens: 13000, stalls: 0 });
    assert.equal(JSON.stringify(s).includes('403'), false);
});

test("a build's view gets its own call lines, and the router's log still gets every line", async () => {
    const logged = []; const mine = [];
    const client = { isOpen: () => false, chat: async () => ({ text: 'ok', costUsd: 0.01, usage: { prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 3 } } }) };
    const router = new ModelRouter({ openrouter: client, onCall: (l) => logged.push(l) });
    const view = router.view({ fields: { requestId: 'r1' }, onCall: (l) => mine.push(l) });
    await view.chat({ model: 'deepseek/x', messages: [] });
    await router.chat({ model: 'deepseek/x', messages: [] }); // another build, through the router itself
    assert.equal(logged.length, 2); assert.equal(mine.length, 1);
    assert.equal(mine[0].requestId, 'r1'); assert.equal(mine[0].reasoningTokens, 3); assert.equal(mine[0].ok, true);
});
