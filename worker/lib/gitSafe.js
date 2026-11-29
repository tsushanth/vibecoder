// Git helpers for the worker. Every git command is run as a program with an argument list (never through a shell), and the values that
// come from a request (repository name, commit id, branch, project id) are checked against strict patterns before they are used.
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

/** A commit id as git prints it: 7 to 40 hex characters. */
export const isCommitSha = (s) => typeof s === 'string' && /^[0-9a-f]{7,40}$/i.test(s);
/** A repository name: letters, digits, dot, underscore, hyphen; not starting with a hyphen or dot; no "..". */
export const isSafeRepoName = (s) => typeof s === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(s) && !s.includes('..') && !s.endsWith('.git');
/** An id used inside a repo name or a folder name. */
export const isSafeId = (s) => typeof s === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/.test(s);
/** A branch name. */
export const isSafeBranch = (s) => typeof s === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$/.test(s) && !s.includes('..') && !s.endsWith('/') && !s.endsWith('.lock');

export class InputError extends Error { constructor(m) { super(m); this.name = 'InputError'; } }
const need = (ok, what) => { if (!ok) throw new InputError(`invalid ${what}`); };

// Error text from git can include the command line, which for a clone holds the access token. Clean it before it is logged or returned.
export const scrub = (s) => String(s ?? '').replace(/(https?:\/\/)[^\s/@"']+@/g, '$1***@');

// ---- git metadata paths -------------------------------------------------------------------------------------------------------
// Files that come from outside (an uploaded bundle, a generated file) must never be written into a repository's own .git folder.
const IGNORABLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const segmentName = (seg) => { let t = seg; try { t = t.normalize('NFKC'); } catch { /* keep as is */ } return t.replace(IGNORABLE, '').toLowerCase().replace(/[.\s]+$/, ''); };
const decoded = (s) => { const out = [s]; let cur = s; for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(cur); if (d === cur) break; out.push(d); cur = d; } catch { break; } } return out; };

/** True when any segment of the path names the git metadata folder: any case, "./", backslashes, "a/../.git", encoded dots, trailing dots or spaces. */
export function hasGitSegment(p) {
    if (typeof p !== 'string') return true;
    for (const v of decoded(p)) {
        const unified = v.replace(/\\/g, '/');
        for (const form of [unified, path.posix.normalize(unified)]) {
            if (form.split('/').some((s) => { const n = segmentName(s); return n === '.git' || n === 'git~1'; })) return true;
        }
    }
    return false;
}

/** Where a bundle entry may be written inside targetDir, or null (outside the folder, a NUL, or a git metadata path). */
export function entryPath(targetDir, name) {
    if (typeof name !== 'string' || !name || name.includes('\0') || hasGitSegment(name)) return null;
    const root = path.resolve(targetDir);
    const out = path.join(root, name);
    if (!out.startsWith(root + path.sep)) return null;
    if (hasGitSegment(path.relative(root, out))) return null;
    return out;
}

// ---- repository check ----------------------------------------------------------------------------------------------------------
// The repository config git writes itself holds only these. Anything else means the folder was changed by someone else, and no git
// command that reads that config is run.
const ALLOWED_CONFIG = {
    core: new Set(['repositoryformatversion', 'filemode', 'bare', 'logallrefupdates', 'ignorecase', 'precomposeunicode', 'symlinks']),
    extensions: new Set(['objectformat', 'refstorage']),
    remote: new Set(['url', 'fetch']),
    branch: new Set(['remote', 'merge']),
    user: new Set(['name', 'email']),
};
const SECTION = /^\s*\[([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]\s*(?:[#;].*)?$/;
const KEYVAL = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*?))?\s*$/;

/** Throws InputError unless <dir>/.git is a plain repository folder with only the config git itself writes. */
export function assertCleanRepo(dir) {
    const gitDir = path.join(dir, '.git');
    let st;
    try { st = fs.lstatSync(gitDir); } catch { throw new InputError('not a repository'); }
    if (!st.isDirectory()) throw new InputError('not a repository');
    for (const f of ['commondir', 'config.worktree', path.join('objects', 'info', 'alternates')]) if (fs.existsSync(path.join(gitDir, f))) throw new InputError('unexpected repository files');
    try { if (fs.readFileSync(path.join(gitDir, 'info', 'attributes'), 'utf8').trim()) throw new InputError('unexpected repository files'); } catch (e) { if (e instanceof InputError) throw e; }
    let text;
    try { text = fs.readFileSync(path.join(gitDir, 'config'), 'utf8'); } catch { throw new InputError('not a repository'); }
    if (text.length > 8192 || text.includes('\0')) throw new InputError('unexpected repository config');
    let section = null;
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim() || /^\s*[#;]/.test(line)) continue;
        const h = SECTION.exec(line);
        if (h) {
            const name = h[1].toLowerCase();
            if (!ALLOWED_CONFIG[name] || (h[2] !== undefined && name !== 'remote' && name !== 'branch')) throw new InputError('unexpected repository config');
            section = name; continue;
        }
        const kv = section && KEYVAL.exec(line);
        if (!kv || line.trimEnd().endsWith('\\') || !ALLOWED_CONFIG[section].has(kv[1].toLowerCase())) throw new InputError('unexpected repository config');
        if (section === 'remote' && kv[1].toLowerCase() === 'url' && (/::/.test(kv[2] || '') || /^\s*-/.test(kv[2] || ''))) throw new InputError('unexpected repository config');
    }
}

// Options every git call gets, whatever the repository config says, and an environment without user or system config.
const SAFE_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', '-c', 'core.pager=cat'];
const safeEnv = () => ({
    PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:file',
});

/**
 * @param {object} o
 * @param {(file:string,args:string[],opts:object)=>any} [o.run] the program runner (execFileSync); replaced in tests
 * @param {(repoName:string)=>string} o.cloneUrl
 * @param {(file:string,args:string[],opts:object)=>Promise<any>} [o.runAsync] the same, without blocking the process; replaced in tests
 * @param {(dir:string)=>void} [o.verifyRepo] checks a repository folder before a command that reads its config runs; replaced in tests
 */
export function makeGit({ run = execFileSync, runAsync = promisify(execFile), cloneUrl, verifyRepo = assertCleanRepo }) {
    const git = (args, opts = {}) => {
        try { return run('git', [...SAFE_CONFIG, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: safeEnv(), ...opts }); }
        catch (err) { const e = new Error(scrub(err?.message).split('\n').slice(0, 2).join(' | ')); e.status = err?.status; throw e; }
    };
    // Same call, without holding the process while git runs (the build worker serves builds from this process).
    const gitAsync = async (args, opts = {}) => {
        try { return (await runAsync('git', [...SAFE_CONFIG, ...args], { env: safeEnv(), maxBuffer: 1024 * 1024, ...opts })).stdout; }
        catch (err) { const e = new Error(scrub(err?.message).split('\n').slice(0, 2).join(' | ')); e.status = err?.code; throw e; }
    };
    const out = (args, opts = {}) => String(git(args, { encoding: 'utf-8', ...opts })).trim();

    return {
        git,
        clone(repoName, targetDir) {
            need(isSafeRepoName(repoName), 'repository name');
            git(['clone', '--quiet', cloneUrl(repoName), targetDir], { timeout: 60000 });
            git(['-C', targetDir, 'config', 'user.email', 'bot@vibecoder.com']);
            git(['-C', targetDir, 'config', 'user.name', 'VibeCoder Bot']);
        },
        commitAndPush(repoDir, message, branch = 'main') {
            need(isSafeBranch(branch), 'branch');
            verifyRepo(repoDir);
            if (branch !== 'main') {
                try { git(['-C', repoDir, 'checkout', branch]); } catch { git(['-C', repoDir, 'checkout', '-b', branch]); }
            }
            git(['-C', repoDir, 'add', '-A']);
            try { git(['-C', repoDir, 'diff', '--cached', '--quiet']); return null; } catch { /* there is something to commit */ }
            try { git(['-C', repoDir, 'reset', 'HEAD', 'CLAUDE.md']); } catch { /* not staged */ }
            try { git(['-C', repoDir, 'reset', 'HEAD', '.claude']); } catch { /* not staged */ }
            git(['-C', repoDir, 'commit', '-m', String(message).replace(/\0/g, '')]);
            const sha = out(['-C', repoDir, 'rev-parse', 'HEAD']);
            git(['-C', repoDir, 'push', 'origin', branch], { timeout: 60000 });
            return sha;
        },
        /** Throws InputError when the commit is not in the clone. */
        hasCommit(repoDir, sha) {
            need(isCommitSha(sha), 'commit id');
            try { git(['-C', repoDir, 'cat-file', '-e', `${sha}^{commit}`]); return true; } catch { return false; }
        },
        /** Puts the files of an older commit in the working tree on main (the next commit becomes the revert). */
        restoreTree(repoDir, sha) {
            need(isCommitSha(sha), 'commit id');
            verifyRepo(repoDir);
            git(['-C', repoDir, 'checkout', 'main']);
            git(['-C', repoDir, 'read-tree', '-u', '--reset', sha]);
        },
        /** New local repository in an empty folder. */
        init(tempDir) {
            git(['init', '--quiet', tempDir]);
            git(['-C', tempDir, 'config', 'user.email', 'bot@vibecoder.com']);
            git(['-C', tempDir, 'config', 'user.name', 'VibeCoder Bot']);
            git(['-C', tempDir, 'branch', '-M', 'main']);
        },
        /** Commit everything in the folder and push it to the app repo as main. Returns the commit id. */
        initialPush(tempDir, repoName) {
            need(isSafeRepoName(repoName), 'repository name');
            verifyRepo(tempDir);
            git(['-C', tempDir, 'add', '-A']);
            git(['-C', tempDir, 'commit', '-m', 'Initial app creation']);
            git(['-C', tempDir, 'remote', 'add', 'origin', cloneUrl(repoName)]);
            git(['-C', tempDir, 'push', '-u', 'origin', 'main'], { timeout: 60000 });
            return out(['-C', tempDir, 'rev-parse', 'HEAD']);
        },
        /** Async: the files of one saved commit into targetDir (no .git is left in the working tree check; the caller removes it). Resolves false when the repo has no such commit. */
        async cloneAtCommit(repoName, sha, targetDir) {
            need(isSafeRepoName(repoName), 'repository name');
            need(isCommitSha(sha), 'commit id');
            const id = sha.toLowerCase();
            await gitAsync(['clone', '--quiet', '--no-checkout', cloneUrl(repoName), targetDir], { timeout: 60000 });
            try { await gitAsync(['-C', targetDir, 'cat-file', '-e', `${id}^{commit}`], { timeout: 15000 }); } catch { return false; }
            verifyRepo(targetDir);
            await gitAsync(['-C', targetDir, '-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', '--force', id], { timeout: 60000 });
            return true;
        },
        /** Async shallow copy of the latest files. */
        async shallowCloneAsync(repoName, targetDir) {
            need(isSafeRepoName(repoName), 'repository name');
            await gitAsync(['clone', '--quiet', '--depth', '1', cloneUrl(repoName), targetDir], { timeout: 45000 });
        },
        /** Shallow copy of the latest files (no history), for the bundle route. */
        shallowClone(repoName, targetDir) {
            need(isSafeRepoName(repoName), 'repository name');
            git(['clone', '--quiet', '--depth', '1', cloneUrl(repoName), targetDir], { timeout: 30000 });
        },
    };
}
