// Service-to-service admin API: register apps and manage their secrets. Called by the VibeBuild backend after it has
// authenticated the creator and checked they own the app. Write-only for secrets: values can be set and deleted, never read.
import { makerTag } from '../auth/maker.js';
import { validOwner, validTier } from '../store/owners.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { validateManifest } from '../vibe-proxy/manifest.js';
import { resolveManifest } from '../vibe-proxy/builtins.js';
import { validateSpec } from '../data/schema.js';

const APP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_FAILED_PER_MIN = 10;
const MAX_VALUE = 4096;
const MAX_DOMAINS = 5;

const digest = (s) => createHash('sha256').update(String(s)).digest();
const json = (status, body) => ({ status, body });
const noBody = (status) => ({ status });

export const ADMIN_SUBS = ['secrets', 'ensure', 'enabled', 'domains', 'manifest', 'copy-secrets', 'schema', 'jobs', 'usage', 'limits', 'verify', 'data', 'stripe-connection', 'maker', 'owner'];
export const ADMIN_PATH = new RegExp(`^/admin/apps/([^/]+)(?:/(${ADMIN_SUBS.join('|')})(?:/([^/]+))?)?$`);
export const ADMIN_BODY_LIMIT = 8192;
// a full schema (20 tables x 30 columns) is bigger than the other admin payloads; the backend caps the schema file it reads at 64 KB, so this leaves room for the wrapper and for a direct caller
export const SCHEMA_BODY_LIMIT = 131072;
const MAX_SCHEMA_ERRORS = 20;

export function createAdmin({ visionStats = null, purgeApp, token, appStore, upsertApp, ensureApp, setEnabled, setDomains, setManifest, copySecrets, connectStore, secretStore, limiterStore, baseDomain, dataExecutor, jobsAdmin, usageAdmin, verifyAdmin, dataAdmin, inboxEnabled = false, guestEnabled = false, submitEnabled = false, makerStore = null, ownerStore = null, warningStore = null, masterKey = null, now = () => Date.now() }) {
    const expected = digest(token);
    const minute = () => Math.floor(now() / 60_000);
    const validDomains = (domains) => Array.isArray(domains) && domains.length <= MAX_DOMAINS && domains.every((d) => typeof d === 'string' && HOSTNAME.test(d) && !d.endsWith(`.${baseDomain}`) && d !== baseDomain);

    async function authorize(headers, ip) {
        const key = `adminfail:${ip}:${minute()}`;
        if ((await limiterStore.get(key)) >= MAX_FAILED_PER_MIN) return json(429, { error: 'too_many_attempts' });
        const m = /^Bearer (.+)$/.exec(headers.authorization || '');
        const ok = !!m && timingSafeEqual(digest(m[1]), expected);
        if (!ok) { await limiterStore.incr(key, 120); return json(401, { error: 'unauthorized' }); }
        return null;
    }

    /** req: { method, pathname, headers, ip, readBody(limit) -> { value } | { error: status } }. Returns { status, body? }. */
    return async function handle(req) {
        const denied = await authorize(req.headers, req.ip);
        if (denied) return denied;
        if (req.pathname === '/admin/ai-vision/stats') {
            // vibe.ai.see counters for one UTC day (vibe-proxy/vision.js): calls, answers, rejects, cap hits, failures, spend. Counts only.
            if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
            const day = req.query?.get?.('day') || new Date(now()).toISOString().slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(400, { error: 'bad_day' });
            if (!visionStats) return json(404, { error: 'not_found' });
            return json(200, await visionStats(day));
        }
        if (req.pathname === '/admin/maker-ai/warnings' || req.pathname === '/admin/maker-ai/warnings/ack') {
            // The "80% of today's AI budget" notices (vibe-proxy/makerBudget.js) the backend sends to makers: GET lists the unsent ones,
            // POST .../ack { owner, day } marks one sent. Owners are account ids, never emails.
            if (!warningStore) return json(404, { error: 'not_found' });
            if (req.pathname.endsWith('/warnings')) {
                if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
                return json(200, { warnings: await warningStore.pending(100) });
            }
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const { owner, day } = body.value || {};
            if (!validOwner(owner) || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(400, { error: 'invalid_warning' });
            return json(200, { acked: await warningStore.ack(owner, day) });
        }
        const m = ADMIN_PATH.exec(req.pathname);
        if (!m) return json(404, { error: 'not_found' });
        const [, appId, sub, name] = m;
        if (!APP_ID.test(appId)) return json(404, { error: 'not_found' });

        if (!sub && req.method === 'GET') {
            // what the app declares, for the key-entry screen: connector names, hosts and which secret each needs. Never a value.
            const app = await appStore.get(appId);
            if (!app) return json(404, { error: 'unknown_app' });
            const connectors = Object.entries(app.manifest?.connectors || {}).map(([name, c]) => ({ name, host: c.host, secret: c.secret ? { name: c.secret.name, in: c.secret.in } : null }));
            // and, when it sells things, how many catalog items: a count only (the key-entry screen asks for the Stripe keys on that basis)
            const catalog = app.manifest?.pay?.catalog;
            return json(200, { enabled: app.enabled, connectors, ...(Array.isArray(catalog) ? { pay: { items: catalog.length } } : {}) });
        }

        if (!sub && req.method === 'DELETE') {
            // Removes the app and everything of its end users: stored files, its database, accounts, jobs, limits. Called by the VibeBuild
            // backend when a project or account is deleted. Answers 404 for an app that is not registered (nothing to remove).
            if (!purgeApp) return json(503, { error: 'purge_unavailable' });
            const out = await purgeApp(appId);
            if (!out.ok) return json(503, { error: out.code || 'purge_failed' });
            if (!out.existed) return json(404, { error: 'unknown_app' });
            return json(200, { purged: true, files: out.files, schema: out.schema });
        }

        if (!sub) {
            if (req.method !== 'PUT') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const { manifest = null, domains = [], enabled = true } = body.value;
            if (typeof enabled !== 'boolean') return json(400, { error: 'invalid_enabled' });
            if (!validDomains(domains)) return json(400, { error: 'invalid_domains' });
            if (manifest !== null) {
                if (typeof manifest !== 'object' || Array.isArray(manifest)) return json(400, { error: 'invalid_manifest', problems: ['manifest must be an object'] });
                const v = validateManifest(manifest);
                if (!v.ok) return json(400, { error: 'invalid_manifest', problems: v.problems.slice(0, 10) });
                try { resolveManifest(manifest); } catch (e) { return json(400, { error: 'invalid_manifest', problems: [e.message] }); }
            }
            await upsertApp({ appId, manifest, domains, enabled });
            return noBody(204);
        }

        if (sub === 'manifest') {
            if (name !== undefined) return json(404, { error: 'not_found' });
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const manifest = body.value.manifest;
            if (manifest === undefined || (manifest !== null && (typeof manifest !== 'object' || Array.isArray(manifest)))) return json(400, { error: 'invalid_manifest', problems: ['manifest must be an object or null'] });
            if (manifest !== null) {
                const v = validateManifest(manifest);
                if (!v.ok) return json(400, { error: 'invalid_manifest', problems: v.problems.slice(0, 10) });
                try { resolveManifest(manifest); } catch (e) { return json(400, { error: 'invalid_manifest', problems: [e.message] }); }
            }
            if (!(await setManifest(appId, manifest))) return json(404, { error: 'unknown_app' });
            return noBody(204);
        }

        if (sub === 'schema' && name === 'plan') {
            // dry run for the confirmation dialog: what a deploy would change right now. Read-only; never provisions or applies.
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            if (!dataExecutor) return json(503, { error: 'schema_unavailable' });
            if (!(await appStore.get(appId))) return json(404, { error: 'unknown_app' });
            const body = await req.readBody(SCHEMA_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const v = validateSpec(body.value.spec, { allowInbox: inboxEnabled, allowGuest: guestEnabled, allowMakerWrite: !!makerStore, allowSubmit: submitEnabled });
            if (!v.ok) return json(400, { error: 'invalid_schema', errors: v.errors.slice(0, MAX_SCHEMA_ERRORS) });
            const out = await dataExecutor.planSchema({ appId, spec: v.spec });
            if (!out.ok) return json(400, { error: 'invalid_schema', errors: (out.errors || []).slice(0, MAX_SCHEMA_ERRORS) });
            return json(200, { ok: true, statements: out.statements, destructive: (out.destructive || []).slice(0, MAX_SCHEMA_ERRORS * 5).map(({ kind, table, column }) => ({ kind, table, ...(column ? { column } : {}) })) });
        }
        if (sub === 'schema') {
            if (name !== undefined) return json(404, { error: 'not_found' });
            if (req.method !== 'GET' && req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            if (!dataExecutor) return json(503, { error: 'schema_unavailable' });
            // checked first so an unknown app id never makes the executor provision a database for it
            if (!(await appStore.get(appId))) return json(404, { error: 'unknown_app' });
            if (req.method === 'GET') {
                const cur = await dataExecutor.peekSpec(appId);
                return json(200, { version: cur.version, spec: cur.spec });
            }
            const body = await req.readBody(SCHEMA_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const allow = body.value.allowDestructive === undefined ? false : body.value.allowDestructive;
            const wider = body.value.allowWiderAccess === undefined ? false : body.value.allowWiderAccess;
            if (typeof allow !== 'boolean' || typeof wider !== 'boolean') return json(400, { error: 'invalid_allow_destructive' });
            const v = validateSpec(body.value.spec, { allowInbox: inboxEnabled, allowGuest: guestEnabled, allowMakerWrite: !!makerStore, allowSubmit: submitEnabled });
            if (!v.ok) return json(400, { error: 'invalid_schema', errors: v.errors.slice(0, MAX_SCHEMA_ERRORS) });
            const out = await dataExecutor.applySchema({ appId, spec: v.spec, allowDestructive: allow, allowWiderAccess: wider });
            if (out.ok) return json(200, { version: out.version, applied: out.applied });
            const errors = out.errors || [];
            if (errors.some((e) => e.code === 'destructive_change_needs_confirmation')) return json(409, { error: 'destructive_change_needs_confirmation', destructive: out.destructive || [] });
            if (errors.some((e) => e.code === 'migration_failed')) return json(422, { error: 'migration_failed' });
            return json(400, { error: 'invalid_schema', errors: errors.slice(0, MAX_SCHEMA_ERRORS) });
        }
        if (sub === 'jobs') {
            if (name !== undefined || !jobsAdmin) return json(404, { error: 'not_found' });
            return jobsAdmin({ appId, method: req.method, readBody: req.readBody });   // validation and storage live in ../jobs/admin.js
        }

        if (sub === 'usage' || sub === 'limits') {
            if (name !== undefined || !usageAdmin) return json(404, { error: 'not_found' });
            return usageAdmin({ appId, sub, method: req.method, query: req.query, readBody: req.readBody });   // see ../vibe-proxy/usage-admin.js
        }

        if (sub === 'data') {
            if (!dataAdmin) return json(404, { error: 'not_found' });   // see ../data/adminData.js
            return dataAdmin({ appId, name, method: req.method, query: req.query });
        }

        if (sub === 'verify') {
            if (!verifyAdmin) return json(404, { error: 'not_found' });
            return verifyAdmin({ appId, name, method: req.method, query: req.query, readBody: req.readBody });   // see ../verify/admin.js
        }

        if (sub === 'stripe-connection') {
            // Stripe Connect: the connected account an app sells through (account id and status only; never a key). Written by the
            // backend after the creator connects, removed when they disconnect. See ../pay/connect.js.
            if (name !== undefined || !connectStore) return json(404, { error: 'not_found' });
            if (!(await appStore.get(appId))) return json(404, { error: 'unknown_app' });
            if (req.method === 'GET') return json(200, { connection: await connectStore.get(appId) });
            if (req.method === 'DELETE') { await connectStore.delete(appId); return noBody(204); }
            if (req.method !== 'PUT') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const { accountId, livemode, chargesEnabled = false, detailsSubmitted = false } = body.value || {};
            if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9]{1,64}$/.test(accountId) || typeof livemode !== 'boolean'
                || typeof chargesEnabled !== 'boolean' || typeof detailsSubmitted !== 'boolean') return json(400, { error: 'invalid_connection' });
            await connectStore.set(appId, { accountId, livemode, chargesEnabled, detailsSubmitted });
            return noBody(204);
        }

        if (sub === 'copy-secrets') {
            if (name !== undefined) return json(404, { error: 'not_found' });
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const from = body.value.from;
            const replace = body.value.replace ?? false;
            if (typeof from !== 'string' || !APP_ID.test(from) || from === appId || typeof replace !== 'boolean') return json(400, { error: 'invalid_source' });
            if (!(await appStore.get(appId)) || !(await appStore.get(from))) return json(404, { error: 'unknown_app' });
            return json(200, { copied: await copySecrets(from, appId, { replace }) });
        }

        if (sub === 'maker') {
            // The app's maker (auth/maker.js): { email } sets it, { email: null } removes it. Only a keyed hash is stored; the address is
            // never echoed. 404 while MAKER_ROLE_ENABLED is off, so the backend treats the feature as absent.
            if (!makerStore) return json(404, { error: 'not_found' });
            if (name !== undefined) return json(404, { error: 'not_found' });
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const email = body.value.email;
            if (email !== null && typeof email !== 'string') return json(400, { error: 'invalid_email' });
            const tag = email === null ? null : makerTag(masterKey, appId, email);
            if (email !== null && !tag) return json(400, { error: 'invalid_email' });
            if (!(await makerStore.set(appId, tag))) return json(404, { error: 'unknown_app' });
            return noBody(204);
        }

        if (sub === 'owner') {
            // Who made the app, for the per-maker AI budget: { owner: "<account id>", tier: "free"|"pro"|"team" } sets it (and moves every
            // app of that owner to the tier), { owner: null } removes it. The account id is opaque; an email is refused.
            if (!ownerStore) return json(404, { error: 'not_found' });
            if (name !== undefined) return json(404, { error: 'not_found' });
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            const { owner, tier = 'free' } = body.value || {};
            if (owner !== null && !validOwner(owner)) return json(400, { error: 'invalid_owner' });
            if (!validTier(tier)) return json(400, { error: 'invalid_tier' });
            if (!(await ownerStore.set(appId, owner, tier))) return json(404, { error: 'unknown_app' });
            return noBody(204);
        }

        if (sub === 'ensure' || sub === 'enabled' || sub === 'domains') {
            if (name !== undefined) return json(404, { error: 'not_found' });
            if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
            if (sub === 'ensure') { await ensureApp({ appId }); return noBody(204); }   // creates if missing; never changes an existing app
            if (sub === 'domains') {
                const body = await req.readBody(ADMIN_BODY_LIMIT);
                if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
                if (!validDomains(body.value.domains)) return json(400, { error: 'invalid_domains' });
                if (!(await setDomains(appId, body.value.domains))) return json(404, { error: 'unknown_app' });
                return noBody(204);
            }
            const body = await req.readBody(ADMIN_BODY_LIMIT);
            if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
            if (typeof body.value.enabled !== 'boolean') return json(400, { error: 'invalid_enabled' });
            if (!(await setEnabled(appId, body.value.enabled))) return json(404, { error: 'unknown_app' });
            return noBody(204);
        }

        if (!(await appStore.get(appId))) return json(404, { error: 'unknown_app' });
        if (name === undefined) {
            if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
            const rows = await secretStore.list(appId);
            return json(200, { secrets: rows.map((r) => ({ name: r.name, updatedAt: r.updatedAt })) });
        }
        if (!SECRET_NAME.test(name)) return json(400, { error: 'invalid_secret_name' });
        if (req.method === 'DELETE') { await secretStore.delete(appId, name); return noBody(204); }
        if (req.method !== 'PUT') return json(405, { error: 'method_not_allowed' });
        const body = await req.readBody(ADMIN_BODY_LIMIT);
        if (body.error) return json(body.error, { error: body.error === 413 ? 'request_too_large' : 'bad_json' });
        const value = body.value.value;
        if (typeof value !== 'string' || !value.length || value.length > MAX_VALUE) return json(400, { error: 'invalid_value' });
        await secretStore.set(appId, name, value);
        return noBody(204);
    };
}
