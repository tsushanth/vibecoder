// Creates the private repo for a new app from an uploaded bundle. The bundle is unpacked and checked FIRST; the repo is created only after
// that worked, and a repo this call created is deleted again if the push fails, so a bad bundle leaves nothing behind.
import fs from 'node:fs';
import path from 'node:path';
import { isSafeId, InputError } from './gitSafe.js';

export async function initProjectRepo({ projectId, bundle, gitOps, unzipBundle, createRepo, deleteRepo, projectsDir, now = Date.now }) {
    if (!isSafeId(projectId)) throw new InputError('invalid project id');
    const repoName = `app-${projectId}`;
    const tempDir = path.join(projectsDir, `init-${projectId}-${now()}`);
    fs.mkdirSync(tempDir, { recursive: true });
    let created = null;
    try {
        gitOps.init(tempDir);
        fs.writeFileSync(path.join(tempDir, '.gitignore'), 'CLAUDE.md\n.claude/\n');
        unzipBundle(bundle, tempDir);
        const claudeMdPath = path.join(tempDir, 'CLAUDE.md');
        if (fs.existsSync(claudeMdPath)) fs.unlinkSync(claudeMdPath);
        created = await createRepo(repoName);
        try {
            const sha = gitOps.initialPush(tempDir, repoName);
            return { success: true, repoName, commitSha: sha };
        } catch (err) {
            // Only a repo this call made is removed; one that already existed (a retry) is left alone.
            if (created && !created.alreadyExists) { try { await deleteRepo(repoName); } catch { /* best effort */ } }
            throw err;
        }
    } finally {
        setTimeout(() => { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* temp folder */ } }, 5000).unref?.();
    }
}
