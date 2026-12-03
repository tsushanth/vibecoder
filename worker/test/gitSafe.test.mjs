import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isCommitSha, isSafeRepoName, isSafeId, isSafeBranch, makeGit, InputError, scrub } from '../lib/gitSafe.js';

const BAD = [';ls', 'a;b', '$(id)', '`id`', 'a\nb', 'a\r\nb', '--x', '-x', 'a b', ' a', 'a ', 'a|b', 'a&b', 'a>b', "a'b", 'a"b', 'a\\b', '../x', 'a/../b', 'é', '１２', '', null, undefined, 5, {}, []];

test('commit ids: 7 to 40 hex characters only', () => {
    for (const ok of ['abc1234', 'ABCDEF1', 'a'.repeat(40)]) assert.equal(isCommitSha(ok), true);
    for (const bad of [...BAD, 'abc123', 'a'.repeat(41), 'g234567', 'abc1234;x', 'abc--123', 'HEAD']) assert.equal(isCommitSha(bad), false, String(bad));
});

test('repository names, ids and branches reject invalid values', () => {
    for (const ok of ['app-0123abcd-0123-4abc-8def-0123456789ab', 'a.b_c-d']) assert.equal(isSafeRepoName(ok), true, ok);
    for (const bad of [...BAD, 'a'.repeat(101), '.hidden', 'x..y', 'x.git', 'a/b']) assert.equal(isSafeRepoName(bad), false, String(bad));
    for (const ok of ['0123abcd-0123-4abc-8def-0123456789ab', 'game_1']) assert.equal(isSafeId(ok), true, ok);
    for (const bad of [...BAD, 'a.b', 'a/b', 'x'.repeat(81)]) assert.equal(isSafeId(bad), false, String(bad));
    for (const ok of ['main', 'feature/x-1', 'v1.2']) assert.equal(isSafeBranch(ok), true, ok);
    for (const bad of [...BAD.filter((b) => b !== 'a/../b'), 'a..b', 'a/', 'x.lock', '/a', 'a/../b']) assert.equal(isSafeBranch(bad), false, String(bad));
});

function rig() {
    const calls = [];
    const run = (file, args, opts) => { calls.push({ file, args, opts }); if (args.includes('rev-parse')) return 'deadbee1234\n'; if (args.includes('--cached')) throw new Error('changes staged'); return ''; };
    return { calls, git: makeGit({ run, cloneUrl: (r) => `https://x-access-token:TOKEN@github.com/Org/${r}.git`, verifyRepo: () => {} }) };
}

test('every git call is a program with an argument list', () => {
    const { calls, git } = rig();
    git.clone('app-0123abcd', '/tmp/w/repo');
    git.shallowClone('app-0123abcd', '/tmp/w/project');
    assert.equal(git.hasCommit('/tmp/w', 'abc1234'), true);
    git.restoreTree('/tmp/w', 'abc1234');
    git.commitAndPush('/tmp/w', 'Tweak: hello', 'main');
    git.commitAndPush('/tmp/w', 'x', 'feature/x');
    git.init('/tmp/w2'); git.initialPush('/tmp/w2', 'app-0123abcd');
    assert.ok(calls.length > 20);
    for (const c of calls) {
        assert.equal(c.file, 'git'); assert.ok(Array.isArray(c.args) && c.args.every((a) => typeof a === 'string'));
        assert.ok(!c.opts.shell, JSON.stringify(c.args));
    }
});

test('rejects invalid ids', () => {
    for (const bad of BAD) {
        const { calls, git } = rig();
        assert.throws(() => git.clone(bad, '/tmp/x'), InputError);
        assert.throws(() => git.shallowClone(bad, '/tmp/x'), InputError);
        assert.throws(() => git.hasCommit('/tmp/x', bad), InputError);
        assert.throws(() => git.restoreTree('/tmp/x', bad), InputError);
        assert.throws(() => git.initialPush('/tmp/x', bad), InputError);
        if (bad !== undefined) assert.throws(() => git.commitAndPush('/tmp/x', 'm', bad), InputError); // undefined means the default branch
        assert.equal(calls.length, 0, String(bad));
    }
});

test('a commit message is passed as one argument', () => {
    const { calls, git } = rig();
    const msg = 'Tweak: `id` $(id) ; "q" \'s\' \\ \n second line';
    git.commitAndPush('/tmp/w', msg);
    const commit = calls.find((c) => c.args.includes('commit'));
    assert.deepEqual(commit.args.slice(-5), ['-C', '/tmp/w', 'commit', '-m', msg]);
});

test('error text is cleaned', () => {
    const git = makeGit({ run: () => { throw new Error('Command failed: git clone https://x-access-token:SECRETVALUE@github.com/o/r.git /tmp/x\nfatal: nope'); }, cloneUrl: () => 'u' });
    try { git.clone('app-0123abcd', '/tmp/x'); assert.fail('should throw'); } catch (e) { assert.ok(!e.message.includes('SECRETVALUE'), e.message); }
    assert.equal(scrub('see https://user:pw@host/x'), 'see https://***@host/x');
});

test('with real git: a commit message with special characters is stored as text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsafe-'));
    try {
        const g = (...a) => execFileSync('git', a, { stdio: 'pipe', encoding: 'utf8' }).trim();
        const bare = path.join(dir, 'remote.git'), work = path.join(dir, 'work');
        g('init', '--bare', '--quiet', '-b', 'main', bare);
        g('clone', '--quiet', bare, work);
        g('-C', work, 'config', 'user.email', 'a@example.com'); g('-C', work, 'config', 'user.name', 'A');
        fs.writeFileSync(path.join(work, 'index.html'), '<p>1</p>');
        const git = makeGit({ cloneUrl: () => bare });
        const marker = path.join(dir, 'marker');
        const msg = `Tweak: \`touch ${marker}1\` $(touch ${marker}2) ; touch ${marker}3\n"quoted"`;
        const sha = git.commitAndPush(work, msg);
        assert.match(sha, /^[0-9a-f]{40}$/);
        assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('marker')), []);
        assert.equal(g('-C', work, 'log', '-1', '--format=%B').trim(), msg.trim());
        assert.equal(git.hasCommit(work, sha.slice(0, 7)), true);
        assert.equal(git.hasCommit(work, 'abcdef1'), false);
        fs.writeFileSync(path.join(work, 'index.html'), '<p>2</p>');
        git.commitAndPush(work, 'second');
        git.restoreTree(work, sha);
        assert.equal(fs.readFileSync(path.join(work, 'index.html'), 'utf8'), '<p>1</p>');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('git commands are not built as shell strings', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const server = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
    const helpers = fs.readFileSync(path.join(here, '..', 'lib', 'gitSafe.js'), 'utf8');
    assert.ok(!/execSync\(\s*`[^`]*git /.test(server), 'a git command is built as a string in server.js');
    assert.ok(!/\bexecSync\b|\bspawn\w*\(/.test(helpers) && /import \{ execFileSync(, execFile)? \} from 'node:child_process'/.test(helpers), 'gitSafe.js uses a string runner');
    assert.ok(!/shell\s*:\s*true/.test(server + helpers));
});
