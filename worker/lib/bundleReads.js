// Read-only bundle routes: the current files of an app repo (/bundle/:repoName) and the files of one saved commit (/bundle-at/:repoName/:sha).
// Nothing is committed, pushed or deployed. Git runs without a shell and without blocking the process (builds are served from the same
// process), at most `max` reads at a time; anything beyond the queue is told to come back. Links are removed before the files are zipped,
// so a link in a repository can not make the zip read another file on this host. Errors return fixed text (git output holds the clone URL).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isAppRepoName } from './githubRepo.js';
import { isCommitSha, isSafeRepoName } from './gitSafe.js';

export const MAX_BUNDLE_BYTES = 25 * 1024 * 1024;

/** A counting semaphore with a short queue. acquire() resolves a release function, or rejects with { busy: true }. */
export function createReadLimiter({ max = 2, maxQueue = 4, waitMs = 8000 } = {}) {
    let active = 0;
    const queue = [];
    const next = () => { while (active < max && queue.length) { const w = queue.shift(); clearTimeout(w.timer); active += 1; w.resolve(once()); } };
    const once = () => { let done = false; return () => { if (done) return; done = true; active -= 1; next(); }; };
    return {
        acquire() {
            if (active < max) { active += 1; return Promise.resolve(once()); }
            if (queue.length >= maxQueue) return Promise.reject({ busy: true });
            return new Promise((resolve, reject) => {
                const w = { resolve, timer: setTimeout(() => { const i = queue.indexOf(w); if (i >= 0) queue.splice(i, 1); reject({ busy: true }); }, waitMs) };
                queue.push(w);
            });
        },
        stats: () => ({ active, queued: queue.length }),
        limits: { max, maxQueue, waitMs },
    };
}

/**
 * Two separate lanes so the public code view can never use up the capacity the creator-facing route needs:
 *  - current:  /bundle/:repoName (publish, app export, GET project, schema plan, GitHub export). Sized generously so that, as
 *              before the code view existed, a realistic number of simultaneous callers wait their turn instead of being refused.
 *              Callers give up after 60 s, so the wait stays under that.
 *  - codeView: /bundle-at/:repoName/:sha (read-only code view and ZIP download): one at a time, a short queue, then 'come back'.
 */
export function createBundleLanes() {
    return {
        current: createReadLimiter({ max: 2, maxQueue: 40, waitMs: 50000 }),
        codeView: createReadLimiter({ max: 1, maxQueue: 2, waitMs: 8000 }),
    };
}

/** Deletes every symbolic link under dir (without following any). Returns how many were removed. */
export function removeSymlinks(dir) {
    let n = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) { fs.unlinkSync(full); n += 1; }
        else if (entry.isDirectory()) n += removeSymlinks(full);
    }
    return n;
}

/**
 * @param {object} o
 * @param {'current'|'at'} o.mode
 * @param {{cloneAtCommit:Function, shallowCloneAsync:Function}} o.gitOps
 * @param {(dir:string)=>Promise<{base64:string,sizeBytes:number}>} o.zipFolder
 * @param {{acquire:()=>Promise<()=>void>}} o.limiter
 * @param {()=>boolean} o.hasToken
 */
export function createBundleHandler({ mode, gitOps, zipFolder, limiter, hasToken, tmpRoot = os.tmpdir() }) {
    return async (req, res) => {
        const { repoName, sha } = req.params;
        if (mode === 'at') { if (!isAppRepoName(repoName) || !isCommitSha(sha)) return res.status(400).json({ error: 'bad repo or commit' }); }
        else if (!isSafeRepoName(repoName)) return res.status(400).json({ error: 'invalid repository name' });
        if (!hasToken()) return res.status(503).json({ error: 'Git not configured' });
        let release;
        try { release = await limiter.acquire(); }
        catch { res.set('Retry-After', '5'); return res.status(503).json({ error: 'Busy', code: 'busy' }); }
        const tmpDir = path.join(tmpRoot, `${mode === 'at' ? 'bundle-at' : 'bundle'}-${crypto.randomUUID()}`);
        try {
            fs.mkdirSync(tmpDir, { recursive: true });
            const dir = path.join(tmpDir, 'project');
            if (mode === 'at') {
                if (!(await gitOps.cloneAtCommit(repoName, sha, dir))) return res.status(404).json({ error: 'Commit not found', code: 'commit_not_found' });
            } else await gitOps.shallowCloneAsync(repoName, dir);
            fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
            removeSymlinks(dir);
            const zip = await zipFolder(dir);
            if (mode === 'at' && zip.sizeBytes > MAX_BUNDLE_BYTES) return res.status(413).json({ error: 'Version too large' });
            res.json({ success: true, bundle: zip.base64, bundleSize: zip.sizeBytes });
        } catch {
            res.status(500).json({ error: mode === 'at' ? 'Failed to read that version' : 'Failed to fetch bundle' });
        } finally {
            release();
            try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp folder */ }
        }
    };
}

