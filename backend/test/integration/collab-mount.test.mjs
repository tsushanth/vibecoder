import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The real server.js with the collaboration flag off (the default) and on: off, the collaboration paths behave exactly like paths that do
// not exist; on, they ask for a sign-in and every other project route is untouched.
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PID = '11111111-2222-4333-8444-555555555555';
const SW = ['mount', 'test', 'worker', 'value', '0123456789'].join('-');
const SI = ['mount', 'test', 'internal', 'value', '0123456789'].join('-');
const children = [];
async function start(extraEnv) {
    const port = 39600 + Math.floor(Math.random() * 400);
    const base = `http://127.0.0.1:${port}`; let out = '';
    const env = { PATH: path.dirname(process.execPath), PORT: String(port), SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_ANON_KEY: 'test-anon-key', WORKER_SECRET: SW, INTERNAL_SECRET: SI, WORKER_URL: 'http://worker.test:3456', NODE_ENV: 'test', ...extraEnv };
    const child = spawn(process.execPath, ['server.js'], { cwd: DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child); child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    const end = Date.now() + 15000;
    for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* not up yet */ } if (Date.now() > end) throw new Error('server did not start: ' + out.slice(-300)); await new Promise((r) => setTimeout(r, 150)); }
    return base;
}
after(() => children.forEach((c) => c.kill()));
const shape = async (r) => [r.status, await r.text()];
const PATHS = [['GET', `/api/projects/${PID}/members`], ['POST', `/api/projects/${PID}/members/invitations`], ['POST', `/api/projects/${PID}/members/accept`], ['GET', '/api/projects/shared-with-me'], ['DELETE', `/api/projects/${PID}/members/${PID}`]];

test('flag off (default): each collaboration path answers exactly as a path that does not exist', async () => {
    const base = await start({});
    for (const [m, p] of PATHS) {
        const mine = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? undefined : '{}' });
        const ghost = await fetch(base + p.replace('members', 'memberz').replace('shared-with-me', 'shared-with-mez'), { method: m, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? undefined : '{}' });
        const [gs, gb] = await shape(ghost); // the 404 page echoes the path: compare with the ghost's spelling put back
        assert.deepEqual(await shape(mine), [gs, gb.replaceAll('memberz', 'members').replaceAll('shared-with-mez', 'shared-with-me')], `${m} ${p}`);
    }
});

test('flag on: collaboration paths ask for a sign-in (401), and the other project routes are not affected', async () => {
    const base = await start({ PROJECT_COLLAB: 'on' });
    for (const [m, p] of PATHS) assert.equal((await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? undefined : '{}' })).status, 401, `${m} ${p}`);
    assert.notEqual((await fetch(`${base}/api/projects/browse`)).status, 401);
    assert.notEqual((await fetch(`${base}/api/projects/${PID}`)).status, 401);
});
