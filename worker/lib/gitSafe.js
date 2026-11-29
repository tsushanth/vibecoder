// Git helpers for the worker. Every git command is run as a program with an argument list (never through a shell), and the values that
// come from a request (repository name, commit id, branch, project id) are checked against strict patterns before they are used.
import { execFileSync } from 'node:child_process';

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

/**
 * @param {object} o
 * @param {(file:string,args:string[],opts:object)=>any} [o.run] the program runner (execFileSync); replaced in tests
 * @param {(repoName:string)=>string} o.cloneUrl
 */
export function makeGit({ run = execFileSync, cloneUrl }) {
    const git = (args, opts = {}) => {
        try { return run('git', args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }); }
        catch (err) { const e = new Error(scrub(err?.message).split('\n')[0]); e.status = err?.status; throw e; }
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
            if (branch !== 'main') {
                try { git(['-C', repoDir, 'checkout', branch]); } catch { git(['-C', repoDir, 'checkout', '-b', branch]); }
            }
            git(['-C', repoDir, 'add', '-A']);
            try { git(['-C', repoDir, 'diff', '--cached', '--quiet']); return null; } catch { /* there is something to commit */ }
            try { git(['-C', repoDir, 'reset', 'HEAD', 'CLAUDE.md']); } catch { /* not staged */ }
            try { git(['-C', repoDir, 'reset', 'HEAD', '.claude']); } catch { /* not staged */ }
            git(['-C', repoDir, 'commit', '-m', String(message)]);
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
            git(['-C', tempDir, 'add', '-A']);
            git(['-C', tempDir, 'commit', '-m', 'Initial app creation']);
            git(['-C', tempDir, 'remote', 'add', 'origin', cloneUrl(repoName)]);
            git(['-C', tempDir, 'push', '-u', 'origin', 'main'], { timeout: 60000 });
            return out(['-C', tempDir, 'rev-parse', 'HEAD']);
        },
        /** Shallow copy of the latest files (no history), for the bundle route. */
        shallowClone(repoName, targetDir) {
            need(isSafeRepoName(repoName), 'repository name');
            git(['clone', '--quiet', '--depth', '1', cloneUrl(repoName), targetDir], { timeout: 30000 });
        },
    };
}
