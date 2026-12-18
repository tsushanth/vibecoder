import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { createLoopbackBuilds } = await import('../../lib/telegram/pipeline.js');

const sse = (...events) => ({ ok: true, status: 200, text: async () => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), json: async () => ({}) });
const jsonRes = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

test('loopback tweak: SSE result, reply, error and HTTP refusals are told apart; the internal signature is sent', async () => {
    const seen = [];
    const run = (res) => createLoopbackBuilds({ baseUrl: 'http://api.test', secret: 'k'.repeat(40), fetchImpl: async (url, init) => { seen.push({ url, init }); return res; } });
    assert.deepEqual(await run(sse({ type: 'progress' }, { type: 'result', success: true, notes: { changed: 'x' } })).tweak({ projectId: 'p1', userId: 'u1', text: 'blue' }), { ok: true, notes: { changed: 'x' } });
    assert.equal(seen[0].url, 'http://api.test/api/projects/p1/tweak');
    assert.deepEqual(JSON.parse(seen[0].init.body), { userId: 'u1', tweakDescription: 'blue', capabilities: ['notes', 'answer'] });
    assert.match(seen[0].init.headers['x-internal-auth'], /^v2\./);
    assert.deepEqual(await run(sse({ type: 'reply', success: true, reply: 'It already does that.' })).tweak({ projectId: 'p1', userId: 'u1', text: 'q' }), { ok: true, reply: 'It already does that.' });
    assert.deepEqual(await run(sse({ type: 'error', error: 'busy', systemBusy: true })).tweak({ projectId: 'p1', userId: 'u1', text: 'q' }), { ok: false, status: 429, systemBusy: true });
    assert.equal((await run(jsonRes(403, { error: 'Only the project creator can tweak this project' })).tweak({ projectId: 'p1', userId: 'u1', text: 'q' })).status, 403);
    assert.deepEqual(await createLoopbackBuilds({ baseUrl: 'http://api.test', fetchImpl: async () => { throw new Error('timeout'); } }).tweak({ projectId: 'p1', userId: 'u1', text: 'q' }), { ok: false, status: 504 });
});

test('loopback fork and start: the copy id comes back; start carries the channel and capabilities', async () => {
    const seen = [];
    const b = createLoopbackBuilds({ baseUrl: 'http://api.test', secret: 'k'.repeat(40), fetchImpl: async (url, init) => { seen.push({ url, init }); return url.endsWith('/fork') ? jsonRes(200, { success: true, projectId: 'p2', title: 'T (Fork)' }) : sse({ type: 'queued', projectId: 'p3' }); } });
    assert.deepEqual(await b.fork({ projectId: 'p1', userId: 'u2', userName: 'Bob' }), { ok: true, projectId: 'p2', title: 'T (Fork)' });
    assert.deepEqual(await b.start({ prompt: 'x', userId: 'u2', source: 'slack', capabilities: ['notes'] }), { ok: true, projectId: 'p3' });
    const body = JSON.parse(seen[1].init.body);
    assert.equal(body.source, 'slack');
    assert.deepEqual(body.capabilities, ['notes']);
    // Telegram keeps its old body
    await b.start({ prompt: 'x', userId: 'u2' });
    assert.deepEqual(JSON.parse(seen[2].init.body).capabilities, ['ask', 'notes', 'answer', 'openQuestions']);
    assert.equal(JSON.parse(seen[2].init.body).source, 'telegram');
});
