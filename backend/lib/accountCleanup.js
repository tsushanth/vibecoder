// Removes the data of a deleted account that lives OUTSIDE the main database, so account deletion leaves nothing behind:
//   - the private GitHub repo the build worker created for each project (deleted through the worker, which alone holds the GitHub token),
//   - the preview screenshots in storage (project-assets/thumbnails/<projectId>.jpg),
//   - the app keys stored in the data proxy's vault (under the project-id app and under each site's subdomain app).
// Every step is idempotent (something already gone counts as done), runs for all items even if one fails, never throws, and logs
// only counts and status codes: no user id, project id, repo name or key name. `failed` names the steps that need a retry.
// `left` names a repo step that asking again may never complete, so it does not hold the account deletion back: the build server
// answered with an error ('github'), or did not find a repo a project had recorded ('github_not_found'). Such a repo can still
// be found later, since its name carries the id of a project that no longer exists.
import { WORKER_URL, WORKER_SECRET } from '../config/constants.js';
import { ownRepoName } from './deletionTargets.js';
import { purgeAppData, removeCustomDomains } from './appDataPurge.js';

const THUMBNAIL_BUCKET = 'project-assets';
const REMOVE_BATCH = 100;

// Runs fn over items with at most `limit` in flight; results keep the item order.
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const lane = async () => { for (;;) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i]); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
    return out;
}

/** The repo names that follow from the projects' ids: the worker names every repo after its project, so this also covers a repo
 *  whose name never got saved. A stored name is not used: it is not proof that the repo is this project's (lib/deletionTargets.js). */
export function repoNamesFor(projects) {
    return [...new Set((projects || []).map((p) => ownRepoName(p?.id)).filter(Boolean))];
}

/** Deletes each repo through the worker. 2xx (including "already gone") is success; anything else, including a worker that
 *  does not know the route yet (404), is a failure, so an old worker never makes this silently do nothing. */
export async function deleteProjectRepos(repoNames, { recorded = [], fetchImpl = globalThis.fetch, workerUrl = WORKER_URL, workerSecret = WORKER_SECRET, log = console.warn, timeoutMs = 30000 } = {}) {
    const results = await mapLimit(repoNames, 4, async (name) => {
        try {
            const r = await fetchImpl(`${workerUrl}/repo/${encodeURIComponent(name)}`, { method: 'DELETE', headers: { 'x-worker-secret': workerSecret }, signal: AbortSignal.timeout(timeoutMs) });
            if (r.ok) {
                const body = await r.json().catch(() => null);
                return { ok: true, missing: body?.alreadyGone === true && recorded.includes(name) };
            }
            return { ok: false, why: `http_${r.status}` };
        } catch (e) {
            return { ok: false, why: e?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
        }
    });
    const bad = results.filter((r) => !r.ok);
    if (bad.length) log(`[account-cleanup] github repos: ${bad.length} of ${repoNames.length} not deleted (${[...new Set(bad.map((b) => b.why))].join(',')})`);
    // The worker only looks in its own organisation, so "already gone" for a repo a project recorded can also mean it is elsewhere.
    const missing = results.filter((r) => r.missing).length;
    if (missing) log(`[account-cleanup] github repos: ${missing} recorded repo(s) not found by the build server`);
    const unanswered = bad.filter((r) => r.why === 'timeout' || r.why === 'unreachable').length;
    return { total: repoNames.length, failed: bad.length, ...(unanswered ? { unanswered } : {}), ...(missing ? { missing } : {}) };
}

/** Removes the stored screenshot of each project. Removing a missing object is not an error in storage. */
export async function deleteThumbnails(projectIds, storage, { log = console.warn } = {}) {
    const paths = (projectIds || []).filter((id) => typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id)).map((id) => `thumbnails/${id}.jpg`);
    let failed = 0;
    for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
        const batch = paths.slice(i, i + REMOVE_BATCH);
        try {
            const { error } = await storage.from(THUMBNAIL_BUCKET).remove(batch);
            if (error) { failed += batch.length; log(`[account-cleanup] screenshots: batch of ${batch.length} not removed (${error.statusCode || error.status || 'error'})`); }
        } catch {
            failed += batch.length; log(`[account-cleanup] screenshots: batch of ${batch.length} not removed (unreachable)`);
        }
    }
    return { total: paths.length, failed };
}

/** Deletes every stored key of each proxy app (project-id apps and subdomain apps). An app the proxy does not know holds none.
 *  With no proxy configured nothing was ever stored (key capture needs it), so that is skipped, not failed. */
export async function deleteAppKeys(appIds, proxyAdmin, { log = console.warn } = {}) {
    const ids = [...new Set((appIds || []).filter((s) => typeof s === 'string' && s))];
    if (!ids.length) return { total: 0, failed: 0, deleted: 0 };
    if (!proxyAdmin?.configured) { log('[account-cleanup] keys: proxy not configured, skipped'); return { total: ids.length, failed: 0, deleted: 0, skipped: true }; }
    let deleted = 0;
    const results = await mapLimit(ids, 4, async (appId) => {
        let names;
        try { names = (await proxyAdmin.listSecrets(appId)).map((s) => s?.name).filter((n) => typeof n === 'string'); }
        catch (e) { return e?.code === 'unknown_app' || e?.status === 404 ? { ok: true } : { ok: false, why: e?.code || 'error' }; }
        let ok = true; let why = '';
        for (const name of names) {
            try { await proxyAdmin.deleteSecret(appId, name); deleted++; }
            catch (e) { if (!(e?.code === 'unknown_app' || e?.status === 404)) { ok = false; why = e?.code || 'error'; } }
        }
        return ok ? { ok: true } : { ok: false, why };
    });
    const bad = results.filter((r) => !r.ok);
    if (bad.length) log(`[account-cleanup] keys: ${bad.length} of ${ids.length} apps not cleared (${[...new Set(bad.map((b) => b.why))].join(',')})`);
    return { total: ids.length, failed: bad.length, deleted };
}

/** All of these, for one account (and, with APP_DATA_PURGE=on, the custom domains and the stored end-user data of its apps). `repos` are the repo names shown to be these projects' own (default: all that follow from their
 *  ids). Returns { failed: ['github'|'screenshots'|'keys', ...], left: ['github'|'github_not_found', ...] } (both empty = everything
 *  removed). The repo step is `failed` when the build server could not be reached (retry), otherwise `left`. Never throws. */
export async function deleteAccountExternalData({ projects, repos: repoNames = repoNamesFor(projects), subdomains = [], deploymentIds = [], db, removeDomain, proxyAdmin, storage, fetchImpl, log = console.warn } = {}) {
    const failed = []; const left = [];
    const ids = (projects || []).map((p) => p?.id).filter(Boolean);
    try {
        const recorded = (projects || []).map((p) => p?.github_repo).filter(Boolean);
        const repos = await deleteProjectRepos(repoNames, { recorded, fetchImpl, log });
        if (repos.unanswered) failed.push('github');
        else if (repos.failed) left.push('github');
        if (repos.missing) left.push('github_not_found');
    } catch { failed.push('github'); }
    try {
        const shots = await deleteThumbnails(ids, storage, { log });
        if (shots.failed) failed.push('screenshots');
    } catch { failed.push('screenshots'); }
    try {
        const keys = await deleteAppKeys([...ids, ...subdomains], proxyAdmin, { log });
        if (keys.failed) failed.push('keys');
    } catch { failed.push('keys'); }
    // Domains first: removing one tells the proxy, which would register the app again after its data was removed.
    try {
        const domains = await removeCustomDomains({ db, deploymentIds, removeDomain, log });
        if (domains.failed) failed.push('domains');
        else {
            const data = await purgeAppData([...ids, ...subdomains], proxyAdmin, { log });
            if (data.failed) failed.push('data');
        }
    } catch { failed.push('data'); }
    return { failed, left };
}
