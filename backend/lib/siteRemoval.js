// Takes published (and preview) sites off the deploy server when the owner unpublishes, deletes a project or deletes an account.
// Removal is idempotent (the deploy server answers 200 for a name that has no files, and a 404 is treated the same), and it never
// throws: a deploy-server outage is logged and reported, and the caller carries on so the user's own delete is never blocked.
import { DEPLOY_SERVER_URL } from '../config/constants.js';
import { deployServerHeaders } from './deployServerAuth.js';
import { reportFailure } from './failureReporter.js';
import { disableDeployedApp } from '../services/appRegistry.js';

const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;
const LANES = 6;

/** The subdomains of a project's deployment rows (any status, so a repeated unpublish retries). Preview sites have no row: see
 *  lib/deletionTargets.js. */
export function projectSiteSubdomains({ deployments = [] } = {}) {
    const out = [];
    for (const d of deployments || []) {
        const v = typeof d?.subdomain === 'string' ? d.subdomain.toLowerCase().trim() : '';
        if (SUBDOMAIN.test(v) && !out.includes(v)) out.push(v);
    }
    return out;
}

// Runs fn over items, a few at a time, starting them in order.
async function inLanes(items, fn) {
    let next = 0;
    const lane = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(LANES, items.length) }, lane));
}

/** Removes each subdomain from the deploy server. Returns { removed, failed } (arrays of names); never throws. */
export async function removeSites(subdomains, { fetchImpl = globalThis.fetch, baseUrl = DEPLOY_SERVER_URL, log = console.warn, timeoutMs = 10000 } = {}) {
    const names = [...new Set((subdomains || []).filter((s) => typeof s === 'string' && SUBDOMAIN.test(s)))];
    const done = new Array(names.length).fill(false);
    let unreachable = null;
    const remove = async (name, i) => {
        if (unreachable) return;
        try {
            const r = await fetchImpl(`${baseUrl}/deploy/${encodeURIComponent(name)}`, { method: 'DELETE', headers: deployServerHeaders(), signal: AbortSignal.timeout(timeoutMs) });
            if (r.ok || r.status === 404) done[i] = true;
            else log(`[site-removal] deploy server answered ${r.status} for ${name}`);
        } catch (e) {
            // Unreachable or timing out: stop here rather than waiting out the timeout once per remaining site.
            unreachable = e?.message || 'error';
        }
    };
    // The first one alone, so an unreachable server is tried once.
    if (names.length) await remove(names[0], 0);
    await inLanes(names.slice(1), (name, i) => remove(name, i + 1));
    const removed = names.filter((_, i) => done[i]); const failed = names.filter((_, i) => !done[i]);
    if (unreachable) log(`[site-removal] could not reach the deploy server (${unreachable}); ${failed.length} site(s) not removed`);
    if (failed.length) reportFailure('deploy:site_removal', new Error('site removal failed'), { failed: String(failed.length), total: String(names.length) });
    return { removed, failed };
}

/** Switches the data-proxy app of each subdomain off, so a deleted site's backing app stops answering. Idempotent (an app that was
 *  never registered, or is already off, counts as done), runs every name, and never throws. Returns { disabled, failed }. */
export async function disableSiteApps(proxyAdmin, subdomains, { log = console.warn } = {}) {
    const names = [...new Set(subdomains || [])];
    const ok = new Array(names.length).fill(false);
    await inLanes(names, async (name, i) => {
        try { ok[i] = await disableDeployedApp(proxyAdmin, name, log); } catch { ok[i] = false; }
    });
    // disableDeployedApp is false both for a proxy failure and when the proxy is not configured or the name is not valid.
    return { disabled: names.filter((_, i) => ok[i]), failed: names.filter((_, i) => !ok[i]) };
}
