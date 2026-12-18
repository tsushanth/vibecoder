// What a single deleted project leaves outside the main database: its sites, the private repo the build server made for it and its
// preview screenshot. Runs AFTER the rows are gone and never throws, so a failure here never undoes or blocks the delete; each one
// is returned in `failed` so the caller can record it. What may be touched is decided by lib/deletionTargets.js.
import { resolveDeletionTargets } from './deletionTargets.js';
import { removeSites, disableSiteApps } from './siteRemoval.js';
import { deleteProjectRepos, deleteThumbnails } from './accountCleanup.js';
import { purgeAppData } from './appDataPurge.js';

/** Resolves { failed: ['ownership'|'proxy'|'sites'|'github'|'github_not_found'|'screenshots'|'data', ...], kept: [{ kind, why, name }] }.
 *  `earlyFailed` carries steps the caller already ran before the rows were deleted (such as 'domains'). 'data' is the app's stored
 *  end-user data (lib/appDataPurge.js; only with APP_DATA_PURGE=on).
 *  'github_not_found': the project had recorded a repo and the build server did not find it, so its removal is not confirmed. */
export async function cleanUpDeletedProject({ project, deployments = [], db, storage, proxyAdmin, fetchImpl, log = console.warn, earlyFailed = [], purge = purgeAppData } = {}) {
    const failed = new Set(earlyFailed); let kept = [];
    const step = async (name, fn) => { try { await fn(); } catch { failed.add(name); } };
    let targets = { sites: [], repos: [] };
    await step('ownership', async () => {
        targets = await resolveDeletionTargets({ db, projects: [project], deployments, log });
        kept = targets.kept;
        if (targets.unchecked.length) failed.add('ownership');
    });
    await Promise.all([
        step('sites', async () => {
            const apps = await disableSiteApps(proxyAdmin, targets.sites, { log });
            if (apps.failed.length && proxyAdmin?.configured) failed.add('proxy');
            if ((await removeSites(targets.sites, { log })).failed.length) failed.add('sites');
        }),
        step('github', async () => {
            const out = await deleteProjectRepos(targets.repos, { recorded: [project.github_repo].filter(Boolean), fetchImpl, log, timeoutMs: 10000 });
            if (out.failed) failed.add('github');
            if (out.missing) failed.add('github_not_found');
        }),
        step('screenshots', async () => {
            if ((await deleteThumbnails([project.id], storage, { log })).failed) failed.add('screenshots');
        }),
    ]);
    // After the sites are off: the apps' own data. Only the names shown to be this project's alone, and the project-id app.
    await step('data', async () => {
        if (failed.has('ownership')) return; // sites unknown: nothing is removed on a guess
        const out = await purge([...targets.sites, project.id], proxyAdmin, { log });
        if (out.failed) failed.add('data');
    });
    return { failed: [...failed], kept };
}
