import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBundleHandler, createReadLimiter, removeSymlinks } from '../lib/bundleReads.js';
import { makeGit } from '../lib/gitSafe.js';
import { initProjectRepo } from '../lib/repoInit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bundlereads-'));
const REPO = 'app-0123abcd-0123-4abc-8def-0123456789ab';
const SHA = 'abc1234';

function res() {
    const r = { code: 200, body: null, headers: {} };
    r.status = (c) => { r.code = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    r.set = (k, v) => { r.headers[k.toLowerCase()] = v; return r; };
    return r;
}
function rig(over = {}) {
    const calls = { clone: [], zip: [] };
    const root = tmp();
    const gitOps = {
        cloneAtCommit: async (repo, sha, dir) => { calls.clone.push(['at', repo, sha]); if (over.missing) return false; fs.mkdirSync(path.join(dir, '.git'), { recursive: true }); fs.writeFileSync(path.join(dir, 'index.html'), '<p>1</p>'); fs.symlinkSync('/etc/hosts', path.join(dir, 'link.txt')); fs.mkdirSync(path.join(dir, 'd')); fs.symlinkSync(dir, path.join(dir, 'd', 'loop')); return true; },
        shallowCloneAsync: async (repo, dir) => { calls.clone.push(['current', repo]); if (over.fail) throw new Error('boom https://x-access-token:SECRETVALUE@github.com/o/r.git'); fs.mkdirSync(path.join(dir, '.git'), { recursive: true }); fs.writeFileSync(path.join(dir, 'index.html'), '<p>1</p>'); fs.symlinkSync('/etc/hosts', path.join(dir, 'link.txt')); },
    };
    const zipFolder = async (dir) => { const names = []; (function walk(d, p = '') { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name), `${p}${e.name}/`); else names.push(`${p}${e.name}${e.isSymbolicLink() ? ' (link)' : ''}`); } })(dir); calls.zip.push(names.sort()); return { base64: Buffer.from(JSON.stringify(names)).toString('base64'), sizeBytes: over.size ?? 10 }; };
    const limiter = over.limiter || createReadLimiter();
    const mk = (mode) => createBundleHandler({ mode, gitOps, zipFolder, limiter, hasToken: () => over.token !== false, tmpRoot: root });
    return { calls, mk, root };
}

test('bundle-at: rejects invalid ids before anything is cloned, queued or created', async () => {
    const { calls, mk, root } = rig();
    for (const [repoName, sha] of [['../x', SHA], ['app-x', SHA], [REPO, 'zzzzzzz'], [REPO, 'abc'], [REPO, 'abc1234;ls'], [REPO, '--x'], ['', SHA], [REPO.toUpperCase(), SHA]]) {
        const r = res(); await mk('at')({ params: { repoName, sha } }, r);
        assert.equal(r.code, 400, `${repoName} ${sha}`);
    }
    assert.deepEqual(calls.clone, []); assert.deepEqual(fs.readdirSync(root), []);
});

test('bundle: rejects an invalid repository name with 400 and clones nothing', async () => {
    const { calls, mk } = rig();
    for (const repoName of ['../x', 'a b', 'a;b', '-x', '.x', 'x..y', '']) { const r = res(); await mk('current')({ params: { repoName } }, r); assert.equal(r.code, 400, repoName); }
    assert.deepEqual(calls.clone, []);
});

test('no repository token: 503 and nothing is cloned', async () => {
    const { calls, mk } = rig({ token: false });
    const r = res(); await mk('at')({ params: { repoName: REPO, sha: SHA } }, r);
    assert.equal(r.code, 503); assert.deepEqual(calls.clone, []);
});

test('links are removed before the files are zipped, in both routes (the zip never sees one)', async () => {
    for (const mode of ['at', 'current']) {
        const { calls, mk, root } = rig();
        const r = res(); await mk(mode)({ params: { repoName: REPO, sha: SHA } }, r);
        assert.equal(r.code, 200, mode); assert.equal(r.body.success, true);
        assert.deepEqual(calls.zip, [['index.html']], mode);
        assert.deepEqual(fs.readdirSync(root), [], 'the temp folder is removed');
    }
});

test('bundle-at: an unknown commit is 404 commit_not_found; the commit id is passed to git as given', async () => {
    const { calls, mk } = rig({ missing: true });
    const r = res(); await mk('at')({ params: { repoName: REPO, sha: 'ABC1234' } }, r);
    assert.deepEqual([r.code, r.body.code], [404, 'commit_not_found']);
    assert.deepEqual(calls.clone, [['at', REPO, 'ABC1234']]);
});

test('bundle-at: a version over 25 MB is 413; errors are fixed text with no git output or token', async () => {
    const big = rig({ size: 26 * 1024 * 1024 }); const r1 = res(); await big.mk('at')({ params: { repoName: REPO, sha: SHA } }, r1); assert.equal(r1.code, 413);
    const bad = rig({ fail: true }); const r2 = res(); await bad.mk('current')({ params: { repoName: REPO } }, r2);
    assert.equal(r2.code, 500); assert.ok(!JSON.stringify(r2.body).includes('SECRET')); assert.equal(r2.body.error, 'Failed to fetch bundle');
});

test('reads run at most two at a time; a third waits, and beyond the queue it is told to come back', async () => {
    const limiter = createReadLimiter({ max: 2, maxQueue: 1, waitMs: 5000 });
    const a = await limiter.acquire(), b = await limiter.acquire();
    let thirdIn = false; const third = limiter.acquire().then((rel) => { thirdIn = true; return rel; });
    await new Promise((r) => setTimeout(r, 20)); assert.equal(thirdIn, false);
    await assert.rejects(limiter.acquire(), { busy: true });
    a(); const t = await third; assert.equal(thirdIn, true); assert.deepEqual(limiter.stats(), { active: 2, queued: 0 });
    a(); // releasing twice does nothing
    assert.equal(limiter.stats().active, 2);
    b(); t(); assert.deepEqual(limiter.stats(), { active: 0, queued: 0 });
    const waiting = createReadLimiter({ max: 1, maxQueue: 5, waitMs: 30 }); const hold = await waiting.acquire();
    await assert.rejects(waiting.acquire(), { busy: true }); hold();
});

test('the handler answers 503 busy with Retry-After when the limiter is full, and clones nothing', async () => {
    const full = { acquire: () => Promise.reject({ busy: true }) };
    const { calls, mk } = rig({ limiter: full });
    const r = res(); await mk('at')({ params: { repoName: REPO, sha: SHA } }, r);
    assert.deepEqual([r.code, r.body.code, r.headers['retry-after']], [503, 'busy', '5']); assert.deepEqual(calls.clone, []);
});

test('the slot is given back after an error', async () => {
    const limiter = createReadLimiter({ max: 1 });
    const { mk } = rig({ fail: true, limiter });
    const r = res(); await mk('current')({ params: { repoName: REPO } }, r);
    assert.equal(r.code, 500); assert.deepEqual(limiter.stats(), { active: 0, queued: 0 });
});

test('a slow git does not hold the process: timers keep running while a clone is pending', async () => {
    const root = tmp();
    const gitOps = { cloneAtCommit: () => new Promise((r) => setTimeout(() => r(false), 150)), shallowCloneAsync: async () => {} };
    const h = createBundleHandler({ mode: 'at', gitOps, zipFolder: async () => ({ base64: '', sizeBytes: 0 }), limiter: createReadLimiter(), hasToken: () => true, tmpRoot: root });
    let ticks = 0; const iv = setInterval(() => { ticks += 1; }, 10);
    const r = res(); await h({ params: { repoName: REPO, sha: SHA } }, r); clearInterval(iv);
    assert.ok(ticks >= 5, String(ticks)); fs.rmSync(root, { recursive: true, force: true });
});

test('removeSymlinks removes links at every depth without following them', () => {
    const d = tmp(); const outside = tmp();
    try {
        fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
        fs.mkdirSync(path.join(d, 'a', 'b'), { recursive: true });
        fs.symlinkSync(outside, path.join(d, 'a', 'b', 'out')); fs.symlinkSync(path.join(outside, 'keep.txt'), path.join(d, 'f')); fs.writeFileSync(path.join(d, 'a', 'real.txt'), 'y');
        assert.equal(removeSymlinks(d), 2);
        assert.deepEqual(fs.readdirSync(d).sort(), ['a']); assert.ok(fs.existsSync(path.join(outside, 'keep.txt')));
    } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

// ---- the real zipProjectFolder from server.js
test('zipProjectFolder (server.js) leaves links out of the zip', async () => {
    const src = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
    const table = /const crcTable = \(\(\) => \{[\s\S]*?\n\}\)\(\);\n/.exec(src);
    const crc = /function crc32\(buf\) \{[\s\S]*?\n\}\n/.exec(src);
    const zip = /function zipProjectFolder\(projectDir\) \{[\s\S]*?\n\}\n/.exec(src);
    assert.ok(table && crc && zip, 'functions not found');
    const dir = tmp();
    const file = path.join(dir, 'z.mjs');
    fs.writeFileSync(file, `import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';\n${table[0]}${crc[0]}\n${zip[0]}\nexport { zipProjectFolder };\n`);
    try {
        const { zipProjectFolder } = await import(pathToFileURL(file).href);
        const proj = path.join(dir, 'p'); fs.mkdirSync(proj);
        fs.writeFileSync(path.join(proj, 'index.html'), '<p>1</p>'); fs.writeFileSync(path.join(dir, 'secret.txt'), 'HOSTSECRET');
        fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(proj, 'link.txt'));
        const out = await zipProjectFolder(proj);
        const bytes = Buffer.from(out.base64, 'base64');
        assert.ok(bytes.includes(Buffer.from('index.html'))); assert.ok(!bytes.includes(Buffer.from('link.txt')));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- real git: the async clone at a commit
test('cloneAtCommit (real git, async): the files of an older commit, false for an unknown commit', async () => {
    const d = tmp();
    try {
        const g = (...a) => execFileSync('git', a, { stdio: 'pipe', encoding: 'utf8' }).trim();
        const bare = path.join(d, 'remote.git'), work = path.join(d, 'work');
        g('init', '--bare', '--quiet', '-b', 'main', bare); g('clone', '--quiet', bare, work);
        g('-C', work, 'config', 'user.email', 'a@example.com'); g('-C', work, 'config', 'user.name', 'A');
        fs.writeFileSync(path.join(work, 'index.html'), '<p>old</p>'); g('-C', work, 'add', '-A'); g('-C', work, 'commit', '-q', '-m', 'one'); const first = g('-C', work, 'rev-parse', 'HEAD');
        fs.writeFileSync(path.join(work, 'index.html'), '<p>new</p>'); g('-C', work, 'commit', '-qam', 'two'); g('-C', work, 'push', '-q', 'origin', 'main');
        const ops = makeGit({ cloneUrl: () => bare });
        const dir = path.join(d, 'out');
        assert.equal(await ops.cloneAtCommit('app-0123abcd', first.slice(0, 7).toUpperCase(), dir), true);
        assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<p>old</p>');
        assert.equal(await ops.cloneAtCommit('app-0123abcd', 'abcdef1', path.join(d, 'out2')), false);
        await ops.shallowCloneAsync('app-0123abcd', path.join(d, 'out3'));
        assert.equal(fs.readFileSync(path.join(d, 'out3', 'index.html'), 'utf8'), '<p>new</p>');
        await assert.rejects(ops.cloneAtCommit('../x', first, path.join(d, 'o4')), /invalid/);
        await assert.rejects(ops.cloneAtCommit('app-0123abcd', 'abc;ls', path.join(d, 'o5')), /invalid/);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('async git calls use the same fixed options, a clean environment and an argument list', async () => {
    const calls = [];
    const ops = makeGit({ runAsync: async (f, a, o) => { calls.push({ f, a, o }); return { stdout: '' }; }, cloneUrl: (r) => r, verifyRepo: () => {} });
    await ops.cloneAtCommit('app-0123abcd', 'abc1234', '/tmp/x');
    assert.ok(calls.length >= 3);
    for (const c of calls) {
        assert.equal(c.f, 'git'); assert.ok(Array.isArray(c.a)); assert.ok(!c.o.shell);
        assert.deepEqual(c.a.slice(0, 4), ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']);
        assert.equal(c.o.env.GIT_CONFIG_NOSYSTEM, '1');
    }
});

// ---- creating the repo for a new app
function initRig(over = {}) {
    const log = []; const root = tmp();
    const deps = {
        projectId: '0123abcd-0123-4abc-8def-0123456789ab', bundle: 'B', projectsDir: root, now: () => 1,
        gitOps: { init: () => log.push('init'), initialPush: () => { log.push('push'); if (over.pushFails) throw new Error('push failed'); return 'sha1'; } },
        unzipBundle: () => { log.push('unzip'); if (over.unzipFails) throw new Error('EEXIST'); },
        createRepo: async () => { log.push('create'); return over.exists ? { success: true, alreadyExists: true } : { success: true }; },
        deleteRepo: async (n) => { log.push(`delete:${n}`); },
    };
    return { log, deps, root };
}
test('a bundle that fails to unpack creates no repository', async () => {
    const { log, deps, root } = initRig({ unzipFails: true });
    await assert.rejects(initProjectRepo(deps), /EEXIST/);
    assert.deepEqual(log, ['init', 'unzip']); fs.rmSync(root, { recursive: true, force: true });
});
test('the repository is created after the bundle was accepted; a failed push removes the repo this call made', async () => {
    const ok = initRig(); const r = await initProjectRepo(ok.deps);
    assert.deepEqual(ok.log, ['init', 'unzip', 'create', 'push']); assert.equal(r.repoName, 'app-0123abcd-0123-4abc-8def-0123456789ab');
    const bad = initRig({ pushFails: true }); await assert.rejects(initProjectRepo(bad.deps), /push failed/);
    assert.deepEqual(bad.log, ['init', 'unzip', 'create', 'push', 'delete:app-0123abcd-0123-4abc-8def-0123456789ab']);
    const again = initRig({ pushFails: true, exists: true }); await assert.rejects(initProjectRepo(again.deps), /push failed/);
    assert.ok(!again.log.some((l) => l.startsWith('delete')), 'a repo that already existed is left alone');
});
test('an invalid project id creates nothing', async () => {
    const { log, deps } = initRig(); await assert.rejects(initProjectRepo({ ...deps, projectId: '../x' }), /invalid/); assert.deepEqual(log, []);
});
