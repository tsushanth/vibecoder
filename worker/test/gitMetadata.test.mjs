import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hasGitSegment, entryPath, assertCleanRepo, makeGit, InputError } from '../lib/gitSafe.js';
import { parseFiles, writeFiles } from '../lib/files.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gitmeta-'));
const g = (...a) => execFileSync('git', a, { stdio: 'pipe', encoding: 'utf8' }).trim();

const GIT_NAMES = ['.git', '.git/config', '.GIT/config', '.Git/HEAD', 'a/.git/hooks/x', 'a/b/.git', './.git/config', '.\\.git\\config', 'a\\.git\\config', 'a/../.git/config', 'a/b/../../.git/config', '%2egit/config', '%2Egit/config', '.%67it/config', '%252egit/config', '.git./config', '.git /config', '.git...', '.G\u200bIT/config', '.\u00adgit/config', '\uff0egit/config', 'GIT~1/config', 'a/./.git/x'];
const OK_NAMES = ['index.html', '.gitignore', '.gitattributes', '.github/workflows/x.yml', 'git/readme.txt', 'a/legit.js', 'gitfile.txt', 'my.git.txt', 'a.git/x.txt', 'css/.gitkeep'];

test('ignores git metadata paths: every spelling is recognised, ordinary dot-files are not', () => {
    for (const n of GIT_NAMES) assert.equal(hasGitSegment(n), true, n);
    for (const n of OK_NAMES) assert.equal(hasGitSegment(n), false, n);
    for (const n of [null, undefined, 5, {}]) assert.equal(hasGitSegment(n), true);
});

test('bundle entry paths: inside the folder, a trailing separator is required, git metadata is refused', () => {
    const root = tmp();
    try {
        assert.equal(entryPath(root, 'index.html'), path.join(root, 'index.html'));
        assert.equal(entryPath(root, 'css/app.css'), path.join(root, 'css', 'app.css'));
        assert.equal(entryPath(root, '.gitignore'), path.join(root, '.gitignore'));
        for (const n of GIT_NAMES) assert.equal(entryPath(root, n), null, n);
        for (const n of ['../x', '../../x', `../${path.basename(root)}-sibling/x`, `../${path.basename(root)}x/f`, 'a/../../x', 'a\0b', '', null]) assert.equal(entryPath(root, n), null, String(n));
        assert.equal(entryPath(root, 'a/../b.txt'), path.join(root, 'b.txt'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- generated files
test('ignores git metadata paths in generated file blocks, in any position and case', () => {
    const block = (p) => `<file path="${p}">x</file>`;
    const text = [block('index.html'), ...GIT_NAMES.map(block), ...OK_NAMES.filter((n) => n !== 'index.html').map(block)].join('\n');
    const { files, rejected } = parseFiles(text);
    assert.deepEqual(Object.keys(files).sort(), ['.gitattributes', '.gitignore', '.github/workflows/x.yml', 'a/legit.js', 'css/.gitkeep', 'git/readme.txt', 'gitfile.txt', 'index.html', 'my.git.txt', 'a.git/x.txt'].sort());
    assert.ok(rejected.length >= GIT_NAMES.length - 3, String(rejected.length));
    const open = parseFiles('<file path=".git/x.html">\n<html></html>');
    assert.deepEqual(open.files, {});
});

test('ignores git metadata paths when writing files', () => {
    const root = tmp();
    try {
        for (const n of GIT_NAMES) assert.throws(() => writeFiles(root, { [n]: 'x' }), /path/, n);
        assert.deepEqual(fs.readdirSync(root), []);
        writeFiles(root, { 'index.html': '<p>', '.gitignore': 'x', 'a/b.css': 'a{}' });
        assert.deepEqual(fs.readdirSync(root).sort(), ['.gitignore', 'a', 'index.html']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- the real unzipBundle from server.js
function zip(entries) {
    const locals = [], centrals = []; let offset = 0;
    for (const [name, data, mode] of entries) {
        const raw = Buffer.from(data), body = zlib.deflateRawSync(raw), nm = Buffer.from(name);
        const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
        const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(mode ? (3 << 8) | 20 : 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(mode ? (mode << 16) >>> 0 : 0, 38); ch.writeUInt32LE(offset, 42);
        locals.push(lh, nm, body); centrals.push(ch, nm); offset += 30 + nm.length + body.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]).toString('base64');
}
async function loadUnzipBundle() {
    const src = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
    const m = /function unzipBundle\(base64Bundle, targetDir\) \{[\s\S]*?\n\}\n/.exec(src);
    assert.ok(m, 'unzipBundle not found in server.js');
    const dir = tmp();
    const file = path.join(dir, 'unzip.mjs');
    fs.writeFileSync(file, `import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';\nimport { entryPath } from ${JSON.stringify(pathToFileURL(path.join(here, '..', 'lib', 'gitSafe.js')).href)};\n${m[0]}\nexport { unzipBundle };\n`);
    const mod = await import(pathToFileURL(file).href);
    return { unzipBundle: mod.unzipBundle, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const listAll = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listAll(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name))])).sort();

test('ignores git metadata paths in uploaded files (unzipBundle), a normal bundle still extracts', async () => {
    const { unzipBundle, cleanup } = await loadUnzipBundle();
    const parent = tmp();
    try {
        const target = path.join(parent, 'init-1');
        fs.mkdirSync(target);
        const sibling = `${target}-x`; // a folder whose name starts with the target's name
        const entries = [['index.html', '<h1>hi</h1>'], ['css/app.css', 'a{}'], ['.gitignore', 'x\n'], ['.github/ci.yml', 'x'],
            ['.git/config', '[core]\n\tfsmonitor = x'], ['.GIT/config', 'x'], ['a/.git/hooks/x', 'x'], ['a/../.git/config', 'x'], ['.git\\config', 'x'], ['%2egit/config', 'x'], ['.git./config', 'x'],
            ['link -> .git/config', '.git/config', 0o120777], ['../init-1-x/f.txt', 'x'], ['../../escape.txt', 'x']];
        unzipBundle(zip(entries), target);
        assert.deepEqual(listAll(target), ['.github/ci.yml', '.gitignore', 'css/app.css', 'index.html', 'link -> .git/config'].sort());
        assert.equal(fs.existsSync(path.join(target, '.git')), false);
        assert.equal(fs.existsSync(sibling), false); assert.equal(fs.existsSync(path.join(parent, 'escape.txt')), false);
    } finally { cleanup(); fs.rmSync(parent, { recursive: true, force: true }); }
});

// ---- the repository check and an upload that carries git metadata, with real git
const PLAIN = '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n[remote "origin"]\n\turl = https://x-access-token:TOKEN@github.com/Org/app-1.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n[user]\n\temail = bot@example.com\n\tname = Bot\n';
test('repository check: only the config git writes is accepted', () => {
    const d = tmp();
    try {
        const put = (cfg) => { fs.mkdirSync(path.join(d, '.git'), { recursive: true }); fs.writeFileSync(path.join(d, '.git', 'config'), cfg); };
        put(PLAIN); assertCleanRepo(d);
        const bad = [
            '[filter "x"]\n\tclean = touch m', '[core]\n\tfsmonitor = touch m', '[core]\n\thooksPath = /x', '[core]\n\tsshCommand = x', '[alias]\n\tx = !touch m', '[include]\n\tpath = /x',
            '[credential]\n\thelper = x', '[diff "x"]\n\ttextconv = x', '[core] fsmonitor = x', '[core]\n\tfilemode = true \\\n\tx = y', '[remote "origin"]\n\turl = ext::sh -c touch% m', '[remote "origin"]\n\turl = -oProxyCommand=x',
            '[remote "origin"]\n\tpushurl = x', '[core "x"]\n\tfilemode = true', 'x = y', '[CORE]\n\tFSMONITOR = x', '[core]\n\tfilemode = true\n\0',
        ];
        for (const cfg of bad) { put(PLAIN + cfg); assert.throws(() => assertCleanRepo(d), InputError, cfg); put(cfg); assert.throws(() => assertCleanRepo(d), InputError, cfg); }
        put(PLAIN);
        fs.mkdirSync(path.join(d, '.git', 'info'), { recursive: true }); fs.writeFileSync(path.join(d, '.git', 'info', 'attributes'), '* filter=x');
        assert.throws(() => assertCleanRepo(d), InputError);
        fs.rmSync(path.join(d, '.git', 'info'), { recursive: true });
        fs.writeFileSync(path.join(d, '.git', 'commondir'), '../x'); assert.throws(() => assertCleanRepo(d), InputError); fs.rmSync(path.join(d, '.git', 'commondir'));
        fs.rmSync(path.join(d, '.git'), { recursive: true }); fs.writeFileSync(path.join(d, '.git'), 'gitdir: /elsewhere');
        assert.throws(() => assertCleanRepo(d), InputError);
        fs.rmSync(path.join(d, '.git')); assert.throws(() => assertCleanRepo(d), InputError);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('ignores git metadata paths in uploaded files (real git), the rest is committed', async () => {
    const { unzipBundle, cleanup } = await loadUnzipBundle();
    const d = tmp();
    try {
        const bare = path.join(d, 'remote.git'), work = path.join(d, 'work'), marker = path.join(d, 'marker');
        g('init', '--bare', '--quiet', '-b', 'main', bare);
        fs.mkdirSync(work);
        const git = makeGit({ cloneUrl: () => bare });
        git.init(work);
        const cfg = `[core]\n\tfsmonitor = touch ${marker}1\n[filter "x"]\n\tclean = touch ${marker}2\n\trequired = true\n`;
        unzipBundle(zip([['index.html', '<h1>1</h1>'], ['.gitattributes', '* filter=x\n'], ['.git/config', cfg], ['.GIT/config', cfg], ['a/.git/config', cfg]]), work);
        const sha = git.initialPush(work, 'app-1');
        assert.match(sha, /^[0-9a-f]{40}$/);
        assert.deepEqual(fs.readdirSync(d).filter((f) => f.startsWith('marker')), []);
        assert.deepEqual(g('-C', work, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort(), ['.gitattributes', 'index.html']);
        assert.ok(!fs.readFileSync(path.join(work, '.git', 'config'), 'utf8').includes('filter'));
    } finally { cleanup(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('repository check: a changed config is refused', () => {
    const d = tmp();
    try {
        const bare = path.join(d, 'remote.git'), work = path.join(d, 'work'), marker = path.join(d, 'marker');
        g('init', '--bare', '--quiet', '-b', 'main', bare);
        g('clone', '--quiet', bare, work);
        const git = makeGit({ cloneUrl: () => bare });
        fs.writeFileSync(path.join(work, 'index.html'), '<p>1</p>');
        g('-C', work, 'config', 'user.email', 'a@example.com'); g('-C', work, 'config', 'user.name', 'A');
        assert.match(git.commitAndPush(work, 'one'), /^[0-9a-f]{40}$/);
        fs.appendFileSync(path.join(work, '.git', 'config'), `[filter "x"]\n\tclean = touch ${marker}\n`);
        fs.writeFileSync(path.join(work, '.gitattributes'), '* filter=x\n'); fs.writeFileSync(path.join(work, 'index.html'), '<p>2</p>');
        assert.throws(() => git.commitAndPush(work, 'two'), InputError);
        assert.throws(() => git.restoreTree(work, 'abcdef1'), InputError);
        assert.equal(fs.existsSync(marker), false);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('git runs with fixed options and a clean environment', () => {
    const calls = [];
    const git = makeGit({ run: (f, a, o) => { calls.push({ f, a, o }); return ''; }, cloneUrl: (r) => r, verifyRepo: () => {} });
    git.clone('app-0123abcd', '/tmp/x');
    for (const c of calls) {
        assert.deepEqual(c.a.slice(0, 8), ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', '-c', 'core.pager=cat']);
        assert.equal(c.o.env.GIT_CONFIG_NOSYSTEM, '1'); assert.equal(c.o.env.GIT_CONFIG_GLOBAL, '/dev/null'); assert.equal(c.o.env.GIT_TERMINAL_PROMPT, '0');
        assert.deepEqual(Object.keys(c.o.env).filter((k) => /TOKEN|SECRET|^GITHUB|KEY/i.test(k)), []);
    }
});

test('error text keeps git\'s own message and drops credentials', () => {
    const git = makeGit({ run: () => { throw new Error('Command failed: git clone https://x-access-token:SECRETVALUE@github.com/o/r.git /x\nfatal: repository not found\nmore'); }, cloneUrl: (r) => r, verifyRepo: () => {} });
    try { git.clone('app-0123abcd', '/x'); assert.fail('throws'); } catch (e) { assert.ok(e.message.includes('repository not found'), e.message); assert.ok(!e.message.includes('SECRETVALUE')); assert.ok(!e.message.includes('more')); }
});
