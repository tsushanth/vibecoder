// Separate read lanes: the creator-facing /bundle route and the public code-view /bundle-at route must not share capacity.
// Git is faked (no network): real clone latency is NOT measured here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBundleHandler, createBundleLanes } from '../lib/bundleReads.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'app-0123abcd-0123-4abc-8def-0123456789ab';
const SHA = 'abc1234';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlelanes-'));
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function res() {
    const r = { code: 200, body: null, headers: {} };
    r.status = (c) => { r.code = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    r.set = (k, v) => { r.headers[k.toLowerCase()] = v; return r; };
    return r;
}
// A fake git whose clones wait for `gate` (a promise) or `delayMs`; counts the most that ran at once.
function fakeGit({ delayMs = 0, gate = null } = {}) {
    const st = { live: 0, peak: 0, started: 0 };
    const run = async (dir) => {
        st.started += 1; st.live += 1; st.peak = Math.max(st.peak, st.live);
        try { if (gate) await gate; else if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'index.html'), 'x'); }
        finally { st.live -= 1; }
    };
    return { st, gitOps: { cloneAtCommit: async (_r, _s, dir) => { await run(dir); return true; }, shallowCloneAsync: async (_r, dir) => { await run(dir); } } };
}
const zipFolder = async () => ({ base64: 'eA==', sizeBytes: 1 });
const handler = (mode, gitOps, limiter) => createBundleHandler({ mode, gitOps, zipFolder, limiter, hasToken: () => true, tmpRoot });
const get = async (h, params) => { const r = res(); await h({ params }, r); return r; };

test('the two routes use different lanes, and the code-view lane is the smaller one', () => {
    const lanes = createBundleLanes();
    assert.notEqual(lanes.current, lanes.codeView);
    assert.ok(lanes.codeView.limits.max <= lanes.current.limits.max);
    assert.ok(lanes.codeView.limits.maxQueue < lanes.current.limits.maxQueue);
});

test('with the three flags off: 10 concurrent /bundle reads all succeed (none is newly answered 503)', async () => {
    const lanes = createBundleLanes();
    const { gitOps, st } = fakeGit({ delayMs: 15 });
    const h = handler('current', gitOps, lanes.current);
    const out = await Promise.all(Array.from({ length: 10 }, () => get(h, { repoName: REPO })));
    assert.deepEqual(out.map((r) => r.code), Array(10).fill(200));
    assert.ok(st.peak <= 2, `at most two git processes at once, saw ${st.peak}`);
});

test('a burst of code-view reads is refused beyond its own small lane, and /bundle still gets served meanwhile', async () => {
    const lanes = createBundleLanes();
    let open; const gate = new Promise((r) => { open = r; });
    const view = fakeGit({ gate }); const creator = fakeGit({ delayMs: 5 });
    const atH = handler('at', view.gitOps, lanes.codeView), curH = handler('current', creator.gitOps, lanes.current);
    const burst = Array.from({ length: 12 }, () => get(atH, { repoName: REPO, sha: SHA }));
    await new Promise((r) => setTimeout(r, 30));
    // the code-view lane is full (slots held, queue full): the extra reads were already told to come back
    assert.ok(view.st.live <= lanes.codeView.limits.max);
    // the creator-facing route is untouched by it
    const mine = await Promise.all(Array.from({ length: 4 }, () => get(curH, { repoName: REPO })));
    assert.deepEqual(mine.map((r) => r.code), [200, 200, 200, 200]);
    open();
    const done = await Promise.all(burst);
    const codes = done.map((r) => r.code);
    assert.equal(codes.filter((c) => c === 200).length, lanes.codeView.limits.max + lanes.codeView.limits.maxQueue);
    assert.equal(codes.filter((c) => c === 503).length, 12 - lanes.codeView.limits.max - lanes.codeView.limits.maxQueue);
});

test('wiring in server.js: /bundle uses the creator lane and /bundle-at the code-view lane (never the same limiter)', () => {
    const src = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
    const cur = /app\.get\('\/bundle\/:repoName'[^\n]*limiter: (\S+?)[,\s}]/.exec(src);
    const at = /app\.get\('\/bundle-at\/:repoName\/:sha'[^\n]*limiter: (\S+?)[,\s}]/.exec(src);
    assert.ok(cur && at, 'both routes found');
    assert.equal(cur[1], 'bundleLanes.current');
    assert.equal(at[1], 'bundleLanes.codeView');
    assert.match(src, /const bundleLanes = createBundleLanes\(\)/);
    assert.equal((src.match(/createReadLimiter\(/g) || []).length, 0, 'no ad-hoc limiter in server.js');
});
