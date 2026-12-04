// Which outside resources a delete may touch. A resource is removed only when it follows from the records of the projects being
// deleted AND no other project refers to it:
//   - sites: the subdomains of their deployment rows, plus the two preview names made from each project id (lib/ownPreview.js);
//   - repos: app-<whole project id>, the name the build server gives every repo.
// A stored address or repo name is never enough on its own. Anything else is kept and counted, so a person can look at it.
import { ownPreviewNames, PROJECT_UUID } from './ownPreview.js';
import { projectSiteSubdomains } from './siteRemoval.js';

const BATCH = 40;

export const ownRepoName = (projectId) => (typeof projectId === 'string' && PROJECT_UUID.test(projectId) ? `app-${projectId}` : null);

/** The single label of an address under our own base domain, or null. */
function siteLabel(url, baseDomain) {
    try {
        const host = new URL(url).hostname.toLowerCase();
        if (!host.endsWith(`.${baseDomain}`)) return null;
        const label = host.slice(0, -(baseDomain.length + 1));
        return label && !label.includes('.') ? label : null;
    } catch { return null; }
}

/** The lowest and highest id a project sharing this preview name could have; null for a name that is not made from an id. */
function idRange(name) {
    const m = /^prev-([0-9a-f]{8})$/.exec(name) || /^preview-([0-9a-f]{8}-[0-9a-f]{3})$/.exec(name);
    if (!m) return null;
    const fill = (c) => { const hex = (m[1].replace('-', '') + c.repeat(32)).slice(0, 32); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`; };
    return [fill('0'), fill('f')];
}

const chunks = (list) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

async function rows(query) {
    const { data, error } = await query;
    if (error) throw Object.assign(new Error('ownership lookup failed'), { code: error.code });
    return data || [];
}

/** The names among `names` that a project outside `deleting` has a record of, or could have written to. Throws on a failed read. */
async function sitesUsedByOthers(db, names, deleting, baseDomain) {
    const used = new Set();
    const others = async (query, add) => { for (const r of await rows(query)) if (!deleting.has(r.project_id ?? r.id)) add(r); };
    const lookups = chunks(names).flatMap((batch) => {
        const urls = batch.flatMap((n) => [`https://${n}.${baseDomain}`, `https://${n}.${baseDomain}/`]);
        return [
            others(db.from('deployments').select('project_id, subdomain').in('subdomain', batch), (r) => used.add(r.subdomain)),
            ...['preview_url', 'published_url'].map((column) => others(db.from('projects').select(`id, ${column}`).in(column, urls), (r) => used.add(siteLabel(r[column], baseDomain)))),
        ];
    });
    // Preview names carry only the start of an id, so another project whose id starts the same way writes to the same site.
    for (const batch of chunks(names.filter(idRange))) {
        const filter = batch.map((n) => { const [lo, hi] = idRange(n); return `and(id.gte.${lo},id.lte.${hi})`; }).join(',');
        lookups.push(others(db.from('projects').select('id').or(filter), (r) => { for (const n of ownPreviewNames(r.id)) used.add(n); }));
    }
    await Promise.all(lookups);
    return used;
}

async function reposUsedByOthers(db, names, deleting) {
    const found = await Promise.all(chunks(names).map((batch) => rows(db.from('projects').select('id, github_repo').in('github_repo', batch))));
    return new Set(found.flat().filter((r) => !deleting.has(r.id)).map((r) => r.github_repo));
}

/**
 * `projects` are ALL the projects being deleted (id, github_repo, preview_url, published_url) and `deployments` their deployment
 * rows; works before and after those rows are gone. Resolves
 *   { sites, repos,                       safe to remove
 *     kept: [{ kind, why, name }],        left in place: 'shared' (another project refers to it) or 'unverified' (stored on a
 *                                         project but not shown to be its own)
 *     unchecked: ['sites'|'repos'] }      the lookup failed, so none of that kind is returned
 * Never throws; logs counts only.
 */
export async function resolveDeletionTargets({ db, projects = [], deployments = [], baseDomain = process.env.BASE_DOMAIN || 'vibebuild.cc', log = console.warn } = {}) {
    const deleting = new Set((projects || []).map((p) => p?.id).filter(Boolean));
    const siteNames = [...new Set([...projectSiteSubdomains({ deployments }), ...(projects || []).flatMap((p) => ownPreviewNames(p?.id))])];
    const repoNames = [...new Set((projects || []).map((p) => ownRepoName(p?.id)).filter(Boolean))];
    const kept = []; const unchecked = [];

    for (const p of projects || []) {
        for (const url of [p?.preview_url, p?.published_url]) {
            const label = siteLabel(url, baseDomain);
            if (label && !siteNames.includes(label)) kept.push({ kind: 'site', why: 'unverified', name: label });
        }
        if (p?.github_repo && p.github_repo !== ownRepoName(p.id)) kept.push({ kind: 'repo', why: 'unverified', name: p.github_repo });
    }

    const settle = async (kind, names, lookup) => {
        try {
            const used = await lookup();
            for (const name of names) if (used.has(name)) kept.push({ kind, why: 'shared', name });
            return names.filter((n) => !used.has(n));
        } catch (e) {
            unchecked.push(`${kind}s`);
            log(`[delete-cleanup] ${kind} ownership could not be checked (${String(e?.code || 'error').slice(0, 20)}); nothing of that kind removed`);
            return [];
        }
    };
    const [sites, repos] = await Promise.all([
        settle('site', siteNames, () => sitesUsedByOthers(db, siteNames, deleting, baseDomain)),
        settle('repo', repoNames, () => reposUsedByOthers(db, repoNames, deleting)),
    ]);

    const unique = [...new Map(kept.map((k) => [`${k.kind}/${k.name}`, k])).values()];
    if (unique.length) log(`[delete-cleanup] left in place: ${unique.filter((k) => k.kind === 'site').length} site(s), ${unique.filter((k) => k.kind === 'repo').length} repo(s) not shown to belong only to what is being deleted`);
    return { sites, repos, kept: unique, unchecked: ['sites', 'repos'].filter((k) => unchecked.includes(k)) };
}
