// When a project or an account is deleted, what the published app collected from other people goes too: its stored files, database,
// sign-in accounts, scheduled jobs and custom domain. This asks the data proxy to remove each of the project's apps (its preview
// and published names, and the project-id app that holds its keys). Behind APP_DATA_PURGE=on; with it off nothing here runs and
// deletion behaves as before. Idempotent (an app the proxy does not know is already gone), never throws, logs counts only.
// A custom domain must be removed BEFORE the app (removing a domain tells the proxy, which would register the app again), and
// before the deployment row that names it is deleted (that row takes the domain row with it).
const APP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const appDataPurgeOn = (env = process.env) => env.APP_DATA_PURGE === 'on';

/** Removes each app from the proxy. Returns { total, failed, skipped }; `skipped` when the switch is off or no proxy is configured. */
export async function purgeAppData(appIds, proxyAdmin, { log = console.warn, on = appDataPurgeOn() } = {}) {
    const ids = [...new Set((appIds || []).filter((s) => typeof s === 'string' && APP_ID.test(s)))];
    if (!on || !proxyAdmin?.configured || typeof proxyAdmin.purgeApp !== 'function') return { total: ids.length, failed: 0, skipped: true };
    let failed = 0;
    for (const id of ids) {
        try { await proxyAdmin.purgeApp(id); } catch (e) {
            if (e?.code === 'unknown_app' || e?.status === 404) continue;
            failed++;
        }
    }
    if (failed) log(`[app-data] ${failed} of ${ids.length} apps not removed`);
    return { total: ids.length, failed, skipped: false };
}

/** Removes the custom domain (certificate, record, the proxy's allowed address) of each deployment. Returns { total, failed, skipped }. */
export async function removeCustomDomains({ db, deploymentIds, removeDomain, log = console.warn, on = appDataPurgeOn() } = {}) {
    const ids = [...new Set((deploymentIds || []).filter((s) => typeof s === 'string' && s))];
    if (!on || !ids.length || typeof removeDomain !== 'function') return { total: 0, failed: 0, skipped: true };
    let rows;
    try {
        const { data, error } = await db.from('custom_domains').select('deployment_id, user_id').in('deployment_id', ids);
        if (error) throw error;
        rows = data || [];
    } catch { log('[app-data] custom domains could not be looked up'); return { total: 0, failed: 1, skipped: false }; }
    let failed = 0;
    for (const r of rows) { try { await removeDomain(r.deployment_id, r.user_id); } catch { failed++; } }
    if (failed) log(`[app-data] ${failed} of ${rows.length} custom domains not removed`);
    return { total: rows.length, failed, skipped: false };
}
