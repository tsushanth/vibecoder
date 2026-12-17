// Starts the real worker against a local stand-in model provider and a local stand-in API. Nothing leaves this machine and no
// model is called.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const WORKER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SECRET = 'e2e-worker-secret';
export const APP = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="o">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('o').textContent='ok'}</script></body></html>`;
export const FILE = `<file path="index.html">\n${APP}\n</file>`;

const serve = (handler) => new Promise((resolve) => {
    const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => handler(req, res, b)); });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
});
const freePort = async () => { const s = await serve(() => {}); s.srv.close(); return s.port; };

/** replies: one string, or a list answered in order (the last one repeats). env: extra worker environment. */
export async function worker(replies, fn, env = {}) {
    const list = Array.isArray(replies) ? replies : [replies];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-collab-'));
    const providerCalls = []; const apiCalls = []; const progressCalls = [];
    const p = await serve((req, res, b) => { providerCalls.push(JSON.parse(b)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: list[Math.min(providerCalls.length - 1, list.length - 1)] }, finish_reason: 'stop' }], usage: { cost: 0.001 } })); });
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
        const post = (route, body) => fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-secret': SECRET }, body: JSON.stringify(body) });
        const generate = (body) => post('/generate', { userId: 'u', projectId: 'p1', prompt: 'a salon page', ...body });
        const callbackUrl = `http://127.0.0.1:${api.port}/api/projects/p1/build-complete`;
        const called = async () => { for (let i = 0; i < 600 && !apiCalls.length; i++) await new Promise((x) => setTimeout(x, 50)); assert.ok(apiCalls.length, 'no callback: ' + log.slice(-600)); return apiCalls[0]; };
        return await fn({ post, generate, callbackUrl, called, providerCalls, progressCalls, health: async () => (await fetch(`http://127.0.0.1:${port}/health`)).json(), log: () => log });
    } finally { child.kill(); p.srv.close(); api.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
