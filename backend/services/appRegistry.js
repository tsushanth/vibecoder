// Keeps the platform proxy's app registry in step with deployments: a deployed app is registered (created if missing,
// never overwritten) and enabled; an undeployed app is switched off. Best effort: a proxy problem is logged by error code
// only and never fails a deploy.
import { manifestFromBundle } from '../lib/bundleManifest.js';

const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;

// With `source` = { projectId, bundle } it also carries the project's connector manifest and keys over:
//   - the manifest in the bundle (vibe.manifest.json) is registered on the subdomain app and on the project-id app, which is the
//     canonical holder of the project's manifest and keys (the key-entry routes write there) and is never enabled for calls;
//   - the project's keys are copied onto the subdomain app, replacing whatever it held, so a reused subdomain cannot keep a
//     previous owner's keys.
// A bundle that cannot be read leaves the registered manifest alone. Manifest or key failures are logged by code and never stop
// the app from being enabled.
const PROJECT_ID = /^[A-Za-z0-9-]{8,64}$/;
const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

//
// Schemas (vibe.schema.json) work differently from keys: the data lives in a per-app database keyed by the app id the browser calls,
// i.e. the subdomain app, so there is nothing to hold under the project-id app and nothing to copy. The schema is pushed to each
// subdomain app being deployed (so a preview and the published app have separate databases and a preview can never touch live data).
// It is never destructive unless `source.allowDestructive === true` (the creator confirmed). A bundle without a schema, or one that
// cannot be read, leaves the existing database alone. A failed push never fails the deploy and is logged by code only; its outcome
// is written to `source.result.schemaStatus` ('applied' | 'unchanged' | 'invalid' | 'needs_confirmation' | 'failed') when a result
// object is given. Absent when the bundle has no readable schema. On 'needs_confirmation' the result also gets `destructive`
// ([{ kind, table, column? }], names only) so the UI can list what would be lost.
import { schemaFromBundle } from '../lib/bundleSchema.js';
import { sanitizeDestructive } from '../lib/schemaDestructive.js';

// Defence in depth for the worker's leak guard: no NEW table is ever created readable by every signed-in person ("authenticated":
// anyone who types an email address reads every row; there is no admin role to limit it). A table counts as already existing, and
// keeps "authenticated", only when a schema PREVIOUSLY PUSHED holds it that way: the app's own live schema, or the live schema of an
// app in `priorAppIds` (a project's preview app: its first publish creates a new, empty database, and an unpublished app built before
// the guard may have a shared list in its preview). Any other table the bundle declares as "authenticated" is pushed as "owner"
// (the names are reported in `result.authenticatedConverted`, names only, and the deploy route tells the builder). If a live schema
// cannot be read nothing is pushed: converting blind could break a live shared table and pushing blind could create a leaking one,
// and the next deploy tries again.
async function liveTables(proxyAdmin, appId) {
    try {
        const cur = await proxyAdmin.getSchema(appId);
        return cur?.spec?.tables && typeof cur.spec.tables === 'object' ? cur.spec.tables : {};
    } catch (e) {
        if (e?.code === 'unknown_app' || e?.status === 404) return {};
        throw e;
    }
}

async function withoutNewAuthenticated(proxyAdmin, subdomain, spec, priorAppIds = []) {
    const tables = spec && typeof spec === 'object' && spec.tables && typeof spec.tables === 'object' ? spec.tables : {};
    const names = Object.keys(tables).filter((n) => tables[n] && tables[n].access === 'authenticated');
    if (!names.length) return { spec, converted: [] };
    const known = [await liveTables(proxyAdmin, subdomain)];
    for (const id of priorAppIds.filter((x) => typeof x === 'string' && x && x !== subdomain).slice(0, 2)) known.push(await liveTables(proxyAdmin, id));
    const converted = names.filter((n) => !known.some((live) => live[n]?.access === 'authenticated'));
    if (!converted.length) return { spec, converted };
    const next = { ...spec, tables: { ...tables } };
    for (const n of converted) next.tables[n] = { ...tables[n], access: 'owner' };
    return { spec: next, converted };
}

export async function pushAppSchema(proxyAdmin, subdomain, bundle, { allowDestructive = false, log = console.warn, result, priorAppIds = [] } = {}) {
    const found = schemaFromBundle(bundle);
    if (found.status !== 'found') return null;
    try {
        const { spec, converted } = await withoutNewAuthenticated(proxyAdmin, subdomain, found.spec, priorAppIds);
        const out = await proxyAdmin.setSchema(subdomain, spec, { allowDestructive: allowDestructive === true });
        if (converted.length && result && typeof result === 'object') result.authenticatedConverted = converted.filter((n) => /^[a-z][a-z0-9_]{0,40}$/.test(n));
        return out?.applied > 0 ? 'applied' : 'unchanged';
    } catch (e) {
        const code = e?.code || 'error';
        log(`[proxy] schema failed app=${subdomain} code=${code}`);
        if (code === 'invalid_schema' || code === 'invalid_allow_destructive') return 'invalid';
        if (code === 'destructive_change_needs_confirmation') {
            if (result && typeof result === 'object') result.destructive = sanitizeDestructive(e?.destructive);   // names only
            return 'needs_confirmation';
        }
        return 'failed';
    }
}

// Scheduled jobs (vibe.jobs.json) follow the same rules as schemas: pushed to each subdomain app being deployed, never failing the
// deploy, logged by code only, and an absent or unreadable file leaves the app's existing jobs alone. They are validated by the
// proxy against the app's tables and connectors, so this runs after the schema and the manifest. Outcome is written to
// `source.result.jobsStatus` ('applied' | 'invalid' | 'failed'); omitted when the bundle has no jobs file.
import { jobsFromBundle } from '../lib/bundleJobs.js';

export async function pushAppJobs(proxyAdmin, subdomain, bundle, { log = console.warn } = {}) {
    const found = jobsFromBundle(bundle);
    if (found.status === 'invalid') return 'invalid';
    if (found.status !== 'found') return null;
    try {
        await proxyAdmin.setJobs(subdomain, found.spec);
        return 'applied';
    } catch (e) {
        const code = e?.code || 'error';
        log(`[proxy] jobs failed app=${subdomain} code=${code}`);
        return code === 'invalid_jobs' || code === 'request_too_large' || code === 'bad_json' ? 'invalid' : 'failed';
    }
}

export async function registerDeployedApp(proxyAdmin, subdomain, log = console.warn, source = {}) {
    if (!proxyAdmin?.configured || typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) return false;
    if (UUID_LIKE.test(subdomain)) return false; // project ids are the platform's own app ids
    const projectId = typeof source?.projectId === 'string' && PROJECT_ID.test(source.projectId) ? source.projectId : null;
    const found = projectId && source.bundle ? manifestFromBundle(source.bundle) : { status: 'unreadable' };
    const step = async (what, fn) => {
        try { await fn(); } catch (e) { if (e?.code !== 'unknown_app' || what !== 'clear') log(`[proxy] ${what} failed app=${subdomain} code=${e?.code || 'error'}`); }
    };
    try {
        await proxyAdmin.ensureApp(subdomain);
        if (found.status === 'found') {
            await step('project app', async () => { await proxyAdmin.ensureApp(projectId); await proxyAdmin.setEnabled(projectId, false); });
            await step('manifest', async () => { await proxyAdmin.setManifest(projectId, found.manifest); await proxyAdmin.setManifest(subdomain, found.manifest); });
            await step('keys', () => proxyAdmin.copySecrets(subdomain, projectId, { replace: true }));
        } else if (found.status === 'none') {
            await step('clear', async () => { await proxyAdmin.setManifest(subdomain, null); });
            await step('clear', async () => { await proxyAdmin.setManifest(projectId, null); });
        }
        if (source?.bundle) {
            const status = await pushAppSchema(proxyAdmin, subdomain, source.bundle, { allowDestructive: source.allowDestructive === true, log, result: source.result, priorAppIds: source.priorAppIds });
            if (status && source.result && typeof source.result === 'object') source.result.schemaStatus = status;
            const jobs = await pushAppJobs(proxyAdmin, subdomain, source.bundle, { log });
            if (jobs && source.result && typeof source.result === 'object') source.result.jobsStatus = jobs;
        }
        await proxyAdmin.setEnabled(subdomain, true);
        return true;
    } catch (e) {
        log(`[proxy] register failed app=${subdomain} code=${e?.code || 'error'}`);
        return false;
    }
}

export async function disableDeployedApp(proxyAdmin, subdomain, log = console.warn) {
    if (!proxyAdmin?.configured || typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) return false;
    try {
        await proxyAdmin.setEnabled(subdomain, false);
        return true;
    } catch (e) {
        if (e?.code === 'unknown_app') return true; // never registered, so already off
        log(`[proxy] disable failed app=${subdomain} code=${e?.code || 'error'}`);
        return false;
    }
}

// Tells the proxy an app's custom domain (or none), so the SDK works when the app is served from it. Best effort.
export async function syncCustomDomain(proxyAdmin, { subdomain, domain } = {}, log = console.warn) {
    if (!proxyAdmin?.configured || typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) return false;
    if (domain !== null && typeof domain !== 'string') return false;
    try {
        await proxyAdmin.ensureApp(subdomain);
        await proxyAdmin.setDomains(subdomain, domain ? [domain] : []);
        return true;
    } catch (e) {
        log(`[proxy] custom domain sync failed app=${subdomain} code=${e?.code || 'error'}`);
        return false;
    }
}
