// Keeps the platform proxy's app registry in step with deployments: a deployed app is registered (created if missing,
// never overwritten) and enabled; an undeployed app is switched off. Best effort: a proxy problem is logged by error code
// only and never fails a deploy.
import { manifestFromBundle } from '../lib/bundleManifest.js';
import { unknownApps } from '../lib/proxyUnknownApps.js';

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
// It is never destructive unless `source.allowDestructive === true`, and never lets more people read an existing table unless
// `source.allowWiderAccess === true` (in both cases the creator confirmed). A bundle without a schema, or one that
// cannot be read, leaves the existing database alone. A failed push never fails the deploy and is logged by code only; its outcome
// is written to `source.result.schemaStatus` ('applied' | 'unchanged' | 'invalid' | 'needs_confirmation' | 'failed') when a result
// object is given. Absent when the bundle has no readable schema. On 'needs_confirmation' the result also gets `destructive`
// ([{ kind, table, column? }], names only) so the UI can list what would be lost.
import { schemaFromBundle } from '../lib/bundleSchema.js';
import { sanitizeDestructive } from '../lib/schemaDestructive.js';

export async function pushAppSchema(proxyAdmin, subdomain, bundle, { allowDestructive = false, allowWiderAccess = false, log = console.warn, result } = {}) {
    const found = schemaFromBundle(bundle);
    if (found.status !== 'found') return null;
    try {
        const out = await proxyAdmin.setSchema(subdomain, found.spec, { allowDestructive: allowDestructive === true, ...(allowWiderAccess === true ? { allowWiderAccess: true } : {}) });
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

// The app's maker (platform/auth/maker.js): the project creator's VibeBuild sign-in address, so the proxy can mark the maker's own session
// (vibe.auth.isMaker) when they sign in to their app. Only a keyed hash is kept on the proxy. `source.makerEmail` (string or null) skips the
// lookup (tests, callers that already have it). The proxy answers not_found while MAKER_ROLE_ENABLED is off; that and every other failure is
// ignored: the maker flag is an extra, never a reason to fail a deploy.
export async function makerEmailFor(projectId, { supabase } = {}) {
    try {
        const db = supabase || (await import('../config/database.js')).supabase;
        const { data: project } = await db.from('projects').select('creator_id').eq('id', projectId).maybeSingle();
        if (!project?.creator_id) return null;
        const { data: user } = await db.from('users').select('email').eq('user_id', project.creator_id).maybeSingle();
        return typeof user?.email === 'string' && user.email.includes('@') ? user.email : null;
    } catch { return null; }
}

async function syncMaker(proxyAdmin, subdomain, projectId, source, log) {
    if (typeof proxyAdmin.setMaker !== 'function' || !projectId) return;
    const email = source.makerEmail !== undefined ? source.makerEmail : await makerEmailFor(projectId);
    // unknown maker: cleared, so a reused subdomain never keeps a previous project's maker
    try { await proxyAdmin.setMaker(subdomain, typeof email === 'string' ? email : null); } catch (e) { if (e?.code !== 'not_found') log(`[proxy] maker failed app=${subdomain} code=${e?.code || 'error'}`); }
}

const OWNER_TIERS = new Set(['free', 'pro', 'team']);
/** The account that made the project and its effective tier (VIBEBUILD_ALL_FREE counts), or null. `source.owner` skips the lookup (tests). */
export async function ownerFor(projectId, { supabase, getStatus } = {}) {
    try {
        const db = supabase || (await import('../config/database.js')).supabase;
        const { data: project } = await db.from('projects').select('creator_id').eq('id', projectId).maybeSingle();
        const owner = typeof project?.creator_id === 'string' && project.creator_id ? project.creator_id : null;
        if (!owner) return null;
        const status = await (getStatus || (await import('./subscriptionService.js')).getSubscriptionStatus)(owner);
        return { owner, tier: OWNER_TIERS.has(status?.tier) ? status.tier : 'free' };
    } catch { return null; }
}

// The per-maker AI budget on the proxy sums the AI spend of every app an account made. Unknown owner: cleared, so a reused subdomain
// never counts against a previous project's maker. Never fails a deploy; 404 means the proxy predates the route.
async function syncOwner(proxyAdmin, subdomain, projectId, source, log) {
    if (typeof proxyAdmin.setOwner !== 'function' || !projectId) return;
    const o = source.owner !== undefined ? source.owner : await ownerFor(projectId);
    try { await proxyAdmin.setOwner(subdomain, o?.owner ?? null, o?.tier ?? 'free'); } catch (e) { if (e?.code !== 'not_found') log(`[proxy] owner failed app=${subdomain} code=${e?.code || 'error'}`); }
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
        unknownApps.forget(subdomain);   // the tier sweep syncs it again from its next pass
        if (found.status === 'found') {
            await step('project app', async () => { await proxyAdmin.ensureApp(projectId); await proxyAdmin.setEnabled(projectId, false); });
            await step('manifest', async () => { await proxyAdmin.setManifest(projectId, found.manifest); await proxyAdmin.setManifest(subdomain, found.manifest); });
            await step('keys', () => proxyAdmin.copySecrets(subdomain, projectId, { replace: true }));
        } else if (found.status === 'none') {
            await step('clear', async () => { await proxyAdmin.setManifest(subdomain, null); });
            await step('clear', async () => { await proxyAdmin.setManifest(projectId, null); });
        }
        if (source?.bundle) {
            const status = await pushAppSchema(proxyAdmin, subdomain, source.bundle, { allowDestructive: source.allowDestructive === true, allowWiderAccess: source.allowWiderAccess === true, log, result: source.result });
            if (status && source.result && typeof source.result === 'object') source.result.schemaStatus = status;
            const jobs = await pushAppJobs(proxyAdmin, subdomain, source.bundle, { log });
            if (jobs && source.result && typeof source.result === 'object') source.result.jobsStatus = jobs;
        }
        await syncMaker(proxyAdmin, subdomain, projectId, source, log);
        await syncOwner(proxyAdmin, subdomain, projectId, source, log);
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
        unknownApps.forget(subdomain);
        await proxyAdmin.setDomains(subdomain, domain ? [domain] : []);
        return true;
    } catch (e) {
        log(`[proxy] custom domain sync failed app=${subdomain} code=${e?.code || 'error'}`);
        return false;
    }
}
