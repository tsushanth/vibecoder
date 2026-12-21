// The real worker process against a local stand-in model provider and a local stand-in API: what happens to a reference
// picture. Nothing leaves this machine, no model is called and the provider key is a throwaway string.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const WORKER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SECRET = 'e2e-worker-secret';
const APP = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Notes</title></head><body><button id="b">go</button><div id="o">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('o').textContent='ok'}</script></body></html>`;
// 1x1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWMJYQAAAABJRU5ErkJggg==';

const serve = (handler) => new Promise((resolve) => {
    const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => handler(req, res, b)); });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
});
const freePort = async () => { const s = await serve(() => {}); s.srv.close(); return s.port; };

// names of the entries in a zip, from its central directory
function zipNames(buf) {
    const names = [];
    for (let i = 0; i + 46 <= buf.length; i++) {
        if (buf.readUInt32LE(i) !== 0x02014b50) continue;
        names.push(buf.toString('utf8', i + 46, i + 46 + buf.readUInt16LE(i + 28)));
    }
    return names;
}

async function build({ body, env = {}, provider }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-ref-'));
    const providerCalls = [];
    const apiCalls = []; const progressCalls = [];
    const p = await serve((req, res, b) => {
        providerCalls.push(JSON.parse(b));
        const [status, out] = provider ? provider(providerCalls.length - 1, providerCalls.at(-1)) : [200, null];
        res.statusCode = status; res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(out || { choices: [{ message: { content: `<file path="index.html">\n${APP}\n</file>` }, finish_reason: 'stop' }], usage: { cost: 0.001 } }));
    });
    // The worker also posts its stage to the API's progress route (/progress, next to build-complete, #422); only the
    // build-complete callback counts as "called back".
    const api = await serve((req, res, b) => { (req.url.split('?')[0].endsWith('/progress') ? progressCalls : apiCalls).push(JSON.parse(b)); res.end('{"success":true}'); });
    const port = await freePort();
    const child = spawn(process.execPath, ['server.js'], { cwd: WORKER_DIR, stdio: ['ignore', 'pipe', 'pipe'], env: {
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, FAILURE_REPORTER_DISABLED: '1', NODE_ENV: 'test', WORKER_PORT: String(port), WORKER_SECRET: SECRET,
        OUTCOME_LOG: path.join(dir, 'outcomes.jsonl'), OPENROUTER_API_KEY: 'local-standin-provider-key', OPENROUTER_BASE_URL: `http://127.0.0.1:${p.port}`,
        DIRECT_PERCENT: '100', CHROME_PATH: '', CLAUDE_BROKER_SECRET_FILE: path.join(dir, 'none'), ...env,
    } });
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    try {
        for (let i = 0; ; i++) {
            try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* not up yet */ }
            if (i > 100) throw new Error('worker did not start: ' + log.slice(-400));
            await new Promise((r) => setTimeout(r, 100));
        }
        const r = await fetch(`http://127.0.0.1:${port}/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-secret': SECRET }, body: JSON.stringify({ userId: 'u', projectId: 'p1', callbackUrl: `http://127.0.0.1:${api.port}/api/projects/p1/build-complete`, callbackSecret: 'cb', ...body }) });
        assert.equal(r.status, 202);
        for (let i = 0; i < 600 && !apiCalls.length; i++) await new Promise((x) => setTimeout(x, 50));
        assert.ok(apiCalls.length, 'the worker never called back: ' + log.slice(-600));
        return { providerCalls, done: apiCalls[0], log };
    } finally { child.kill(); p.srv.close(); api.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

const imagePart = (call) => {
    const content = call.messages[1].content;
    return Array.isArray(content) ? content.find((c) => c.type === 'image_url') : undefined;
};

test('the attached reference picture reaches the model on a default configuration', async () => {
    const r = await build({ body: { prompt: 'A notes app that looks like my picture', referenceImage: PNG } });
    assert.equal(r.done.status, 'ready');
    assert.equal(r.providerCalls[0].model, 'openai/gpt-5.6-luna');
    assert.equal(imagePart(r.providerCalls[0])?.image_url.url, `data:image/png;base64,${PNG}`);
});

test('the reference picture is an input only: the bundle holds the app files and nothing else', async () => {
    const r = await build({ body: { prompt: 'A notes app that looks like my picture', referenceImage: PNG } });
    const names = zipNames(Buffer.from(r.done.bundle, 'base64'));
    assert.deepEqual(names, ['index.html']);
});

test('without a picture the request is the same plain text as before', async () => {
    const r = await build({ body: { prompt: 'A notes app' } });
    assert.equal(typeof r.providerCalls[0].messages[1].content, 'string');
    assert.doesNotMatch(r.providerCalls[0].messages[1].content, /reference picture/i);
});

test('a text-only chain, or DIRECT_VISION_MODELS set empty, sends no picture and the build still finishes', async () => {
    for (const env of [{ DIRECT_VISION_MODELS: '' }, { DIRECT_MODELS: 'deepseek/deepseek-v4-pro' }]) {
        const r = await build({ env, body: { prompt: 'A notes app', referenceImage: PNG } });
        assert.equal(r.done.status, 'ready');
        assert.equal(imagePart(r.providerCalls[0]), undefined);
        assert.match(r.log, /"picture":"not_sent"/);
    }
});

test('a picture the provider refuses, or one that cannot be read, does not fail the build', async () => {
    const refused = await build({ body: { prompt: 'A notes app', referenceImage: PNG }, provider: (n) => (n === 0 ? [400, { error: 'bad image' }] : [200, null]) });
    assert.equal(refused.done.status, 'ready');
    assert.equal(refused.providerCalls.length, 2);
    assert.equal(refused.providerCalls[1].model, 'openai/gpt-5.6-luna');
    assert.equal(typeof refused.providerCalls[1].messages[1].content, 'string');
    const junk = await build({ body: { prompt: 'A notes app', referenceImage: Buffer.from('not a picture').toString('base64') } });
    assert.equal(junk.done.status, 'ready');
    assert.match(junk.log, /"picture":"image_unreadable"/);
});

test('a picture is recorded as sent on the outcome line', async () => {
    const r = await build({ body: { prompt: 'A notes app', referenceImage: PNG } });
    assert.match(r.log, /"event":"build_outcome"[^\n]*"picture":"sent"/);
});

test('the ready callback only reports an unused picture when explicitly enabled', async () => {
    for (const enabled of ['false', 'true']) {
        const r = await build({
            env: { DIRECT_VISION_MODELS: '', BUILD_REPORT_ENABLED: enabled },
            body: { prompt: 'A notes app', referenceImage: PNG },
        });
        assert.equal(r.done.check?.picture, enabled === 'true' ? 'not_sent' : undefined);
    }
});
