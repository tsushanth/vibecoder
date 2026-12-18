// Retry queue for the private GitHub repos of deleted projects. Deleting a project or an account removes the rows, then asks the
// build server to delete each app-<projectId> repo (lib/accountCleanup.js). When that fails (the server's token cannot delete repos,
// the server is down) nothing remembered the repo, so it stayed forever. Now the repo names are queued BEFORE the rows go, and a
// sweep on the API's own clock retries each one until the build server confirms it is gone (deleted or already gone).
//
// Safety: a queued repo is only deleted while its project row does not exist. A row that is still there after a day means the
// delete never happened (or failed), so the entry is dropped without touching the repo. Only app-<uuid> names are accepted.
// Logs carry counts and status codes only: no repo name, project id or user id.
import { deleteProjectRepos } from './accountCleanup.js';
import { ownRepoName } from './deletionTargets.js';

export const QUEUE_TABLE = 'vibebuild_repo_deletions';
const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_BACKOFF_MS = 15 * 60 * 1000;

/** The wait before the next try after `attempts` failures: 15 min doubling, at most a day. */
export const backoffMs = (attempts) => Math.min(DAY_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, Math.min(attempts - 1, 10)));

/** Queues app-<id> for each project id (ids that are not project uuids are skipped). Never throws; resolves the number queued, or -1
 *  when the write failed (the inline delete still runs; only the retry is lost). Already-queued names are left as they are. */
export async function enqueueRepoDeletions(db, projectIds, { now = Date.now, log = console.warn } = {}) {
    const at = new Date(now()).toISOString();
    const rows = [...new Set((projectIds || []).map(ownRepoName).filter(Boolean))].map((repo_name) => ({ repo_name, project_id: repo_name.slice(4), queued_at: at, next_attempt_at: at }));
    if (!rows.length) return 0;
    try {
        const { error } = await db.from(QUEUE_TABLE).upsert(rows, { onConflict: 'repo_name', ignoreDuplicates: true });
        if (error) { log(`[repo-queue] could not queue ${rows.length} repo(s) (${String(error.code || 'error').slice(0, 20)})`); return -1; }
        return rows.length;
    } catch {
        log(`[repo-queue] could not queue ${rows.length} repo(s) (unreachable)`);
        return -1;
    }
}

/**
 * One pass: takes up to `batch` due entries, checks which projects still exist, and asks the build server to delete the repo of
 * each project that does not. Resolves { due, deleted, failed, dropped, skipped } (skipped = project still there, less than a day
 * old, kept for later) or { error } when the queue or the projects could not be read (then nothing is deleted). Never throws.
 */
export async function retryRepoDeletions({ db, deleteRepos = deleteProjectRepos, now = Date.now, batch = 20, log = console.warn } = {}) {
    const t = now();
    let due;
    try {
        const { data, error } = await db.from(QUEUE_TABLE).select('repo_name, project_id, attempts, queued_at')
            .lte('next_attempt_at', new Date(t).toISOString()).order('next_attempt_at', { ascending: true }).limit(batch);
        if (error) return { error: 'queue_read' };
        due = (data || []).filter((r) => ownRepoName(r?.project_id) === r?.repo_name);
    } catch { return { error: 'queue_read' }; }
    const out = { due: due.length, deleted: 0, failed: 0, dropped: 0, skipped: 0 };
    if (!due.length) return out;

    let live;
    try {
        // A project row with the id, or any project that records the repo name, keeps the repo (lib/deletionTargets.js rule).
        const [byId, byRepo] = await Promise.all([
            db.from('projects').select('id').in('id', due.map((r) => r.project_id)),
            db.from('projects').select('github_repo').in('github_repo', due.map((r) => r.repo_name)),
        ]);
        if (byId.error || byRepo.error || !Array.isArray(byId.data) || !Array.isArray(byRepo.data)) return { error: 'projects_read' };   // never act on a read we could not make
        live = new Set([...byId.data.map((r) => String(r.id)), ...byRepo.data.map((r) => String(r.github_repo).slice(4))]);
    } catch { return { error: 'projects_read' }; }

    const settle = async (name, build) => { try { await build(db.from(QUEUE_TABLE)).eq('repo_name', name); } catch { /* next pass tries again */ } };
    for (const row of due) {
        if (live.has(row.project_id)) {
            const age = t - Date.parse(row.queued_at);
            if (Number.isFinite(age) && age > DAY_MS) { out.dropped++; await settle(row.repo_name, (q) => q.delete()); }
            else out.skipped++;
            continue;
        }
        const res = await deleteRepos([row.repo_name], { log: () => {} });
        if (res && res.total === 1 && res.failed === 0) {
            out.deleted++;
            await settle(row.repo_name, (q) => q.delete());
        } else {
            out.failed++;
            const attempts = (Number(row.attempts) || 0) + 1;
            await settle(row.repo_name, (q) => q.update({ attempts, last_attempt_at: new Date(t).toISOString(), next_attempt_at: new Date(t + backoffMs(attempts)).toISOString() }));
        }
    }
    if (out.deleted || out.failed || out.dropped) log(`[repo-queue] due=${out.due} deleted=${out.deleted} failed=${out.failed} dropped=${out.dropped} skipped=${out.skipped}`);
    return out;
}

/** Runs retryRepoDeletions every `everyMs` (default 30 min) without keeping the process alive. Returns a stop function. */
export function startRepoDeletionSweep(opts, everyMs = 30 * 60 * 1000) {
    let running = false;
    const t = setInterval(async () => {
        if (running) return;
        running = true;
        try { await retryRepoDeletions(opts()); } finally { running = false; }
    }, everyMs);
    t.unref?.();
    return () => clearInterval(t);
}
