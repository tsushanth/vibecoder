import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
import { memoryHandler } from '../helpers/memoryDb.mjs';
const { supabase } = await import('../../config/database.js');
const reporter = await import('../../lib/failureReporter.js');

// Deleting one project, end to end through the real route, with the build server, deploy server, storage and proxy mocked.
const A = '0123abcd-0123-4abc-8def-0123456789ab'; const B = '9999abcd-0123-4abc-8def-0123456789ab';
const url = (n) => `https://${n}.vibebuild.cc`;
let tables; let fail;
const reset = ({ a = {}, b = {}, deployments = [] } = {}) => {
    tables = {
        users: [{ user_id: 'owner', email: 'owner@example.com' }],
        projects: [
            { id: A, creator_id: 'owner', github_repo: `app-${A}`, preview_url: url('prev-0123abcd'), published_url: null, ...a },
            { id: B, creator_id: 'other', github_repo: `app-${B}`, preview_url: url('prev-9999abcd'), published_url: null, ...b },
        ],
        deployments: deployments.map((d) => ({ ...d })),
    };
    fail = () => null; calls.length = 0; removed.length = 0; logs.length = 0; reports.length = 0;
    worker = { status: 200, body: '{"success":true}', throws: false }; deployStatus = 200; storageError = null;
};
const calls = []; const removed = []; const logs = []; const reports = [];
let worker; let deployStatus; let storageError;
let restore; let srv; let appRef; const realFetch = globalThis.fetch; const realFrom = () => {};
const storage = { from: (bucket) => ({ remove: async (paths) => { if (storageError) return { data: null, error: storageError }; removed.push({ bucket, paths }); return { data: [], error: null }; } }) };
const realGetUser = supabase.auth.getUser;

before(async () => {
    restore = stubSupabase(supabase, (q) => memoryHandler(tables, { fail })(q));
    supabase.auth.getUser = async (t) => ({ data: { user: { id: String(t).slice(4) } }, error: null });
    reporter._setSink((r) => reports.push(r));
    globalThis.fetch = (u, opts = {}) => {
        const x = new URL(String(u));
        if (x.hostname === '127.0.0.1') return realFetch(u, opts);
        calls.push(`${opts.method || 'GET'} ${x.origin === 'http://worker.test:3456' ? 'worker' : 'sites'}${x.pathname}`);
        if (x.origin === 'http://worker.test:3456') return worker.throws ? Promise.reject(new Error('ECONNREFUSED')) : Promise.resolve(new Response(worker.body, { status: worker.status }));
        return Promise.resolve(new Response('{}', { status: deployStatus }));
    };
    const { default: projects } = await import('../../routes/projects.routes.js');
    const app = express(); app.use(express.json()); appRef = app;
    app.locals.storage = storage;
    app.locals.proxyAdmin = { configured: true, setEnabled: async () => {} };
    app.use('/api/projects', projects);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; supabase.auth.getUser = realGetUser; reporter._setSink(null); restore(); realFrom(); await srv.close(); });

const del = async (id = A) => {
    const o = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.error = () => {}; console.warn = (...m) => logs.push(m.join(' '));
    try {
        const r = await realFetch(`${srv.base}/api/projects/${id}`, { method: 'DELETE', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner' }, body: JSON.stringify({ userId: 'owner' }) });
        return { status: r.status, body: await r.json() };
    } finally { Object.assign(console, o); }
};
const ids = () => tables.projects.map((p) => p.id);

test('removes the repo through the route the build server has, both preview sites (prev- too), the published site and the screenshot', async () => {
    reset({ a: { preview_url: null, published_url: url('my-app') }, deployments: [{ project_id: A, subdomain: 'my-app' }] });
    const r = await del();
    assert.deepEqual([r.status, r.body], [200, { success: true }]);
    assert.deepEqual(calls.sort(), [`DELETE worker/repo/app-${A}`, 'DELETE sites/deploy/my-app', 'DELETE sites/deploy/prev-0123abcd', 'DELETE sites/deploy/preview-0123abcd-012'].sort());
    assert.deepEqual(removed, [{ bucket: 'project-assets', paths: [`thumbnails/${A}.jpg`] }]);
    assert.deepEqual(ids(), [B]); assert.deepEqual(reports, []);
});

test('a recorded repo the build server does not find is not reported as deleted', async () => {
    reset(); worker.body = '{"success":true,"deleted":false,"alreadyGone":true}';
    const r = await del();
    assert.deepEqual([r.status, r.body], [200, { success: true, cleanup: { failed: ['github_not_found'], kept: 0 } }]);
    assert.ok(logs.some((m) => m.includes(A) && m.includes('github_not_found')));
    assert.ok(reports.some((x) => x.flow === 'delete:cleanup'));
});

test('a repo whose name was never saved is still deleted by the project id, and its absence is not a problem', async () => {
    reset({ a: { github_repo: null } }); worker.body = '{"success":true,"deleted":false,"alreadyGone":true}';
    assert.deepEqual((await del()).body, { success: true });
    assert.ok(calls.includes(`DELETE worker/repo/app-${A}`));
});

for (const [name, setup, expected] of [
    ['the build server refuses', () => { worker.status = 502; }, ['github']],
    ['the build server has no such route', () => { worker.status = 404; }, ['github']],
    ['the build server cannot be reached', () => { worker.throws = true; }, ['github']],
    ['the deploy server fails', () => { deployStatus = 502; }, ['sites']],
    ['storage fails', () => { storageError = { statusCode: '500' }; }, ['screenshots']],
    ['ownership cannot be looked up', () => { fail = (q) => (q.op === 'select' && q.filters.some((f) => f[0] === 'in' || f[0] === 'or') ? { code: '57014' } : null); }, ['ownership']],
]) {
    test(`when ${name}, the project is still deleted, and the answer, the log and the report all say what is left`, async () => {
        reset(); setup();
        const r = await del();
        assert.equal(r.status, 200); assert.equal(r.body.success, true); assert.deepEqual(r.body.cleanup.failed, expected);
        assert.deepEqual(ids(), [B]);
        assert.ok(logs.some((m) => m.includes(A) && m.includes(expected[0])), logs.join('\n'));
        assert.ok(reports.some((x) => x.flow === 'delete:cleanup' && !JSON.stringify(x).includes(A)), JSON.stringify(reports));
    });
}

test('when ownership cannot be looked up nothing outside the database that needs it is touched', async () => {
    reset(); fail = (q) => (q.op === 'select' && q.filters.some((f) => f[0] === 'in' || f[0] === 'or') ? { code: '57014' } : null);
    await del();
    assert.deepEqual(calls, []);
});

test('must NOT delete: another person\'s repo and preview named in this project\'s stored fields', async () => {
    reset({ a: { github_repo: `app-${B}`, preview_url: url('prev-9999abcd') } });
    const r = await del();
    assert.equal(r.status, 200); assert.deepEqual(r.body.cleanup, { failed: [], kept: 2 });
    assert.ok(!calls.some((c) => c.includes(B) || c.includes('9999abcd')), calls.join(','));
});

test('must NOT delete: a repo and a site a remix still refers to', async () => {
    reset({ b: { github_repo: `app-${A}`, published_url: url('my-app') }, deployments: [{ project_id: A, subdomain: 'my-app' }] });
    const r = await del();
    assert.equal(r.status, 200); assert.deepEqual(r.body.cleanup, { failed: [], kept: 2 });
    assert.ok(!calls.some((c) => c.endsWith('/my-app') || c.includes('/repo/')), calls.join(','));
    assert.ok(calls.includes('DELETE sites/deploy/prev-0123abcd'));
});

test('a failed read of the deployment rows stops before anything is deleted, so a retry still finds the published site', async () => {
    reset({ deployments: [{ project_id: A, subdomain: 'my-app' }] });
    fail = (q) => (q.table === 'deployments' && q.op === 'select' ? { message: 'down' } : null);
    const r = await del();
    assert.equal(r.status, 500); assert.deepEqual(ids(), [A, B]); assert.deepEqual(calls, []);
});

// ---- the app's stored end-user data goes with the project (APP_DATA_PURGE=on) ----
const events = []; let purgeFails = null;
const withPurge = async (fn) => {
    const proxy = appRef.locals.proxyAdmin; const rd = appRef.locals.removeDomain;
    appRef.locals.proxyAdmin = { configured: true, setEnabled: async () => {}, purgeApp: async (id) => { events.push(`purge:${id}`); if (purgeFails === id) throw Object.assign(new Error('x'), { code: 'files_not_removed' }); if (id.startsWith('prev')) throw Object.assign(new Error('x'), { code: 'unknown_app', status: 404 }); } };
    appRef.locals.removeDomain = async (dep, user) => { events.push(`domain:${dep}:${user}`); };
    process.env.APP_DATA_PURGE = 'on'; events.length = 0; purgeFails = null;
    try { await fn(); } finally { delete process.env.APP_DATA_PURGE; appRef.locals.proxyAdmin = proxy; appRef.locals.removeDomain = rd; }
};

test('with the switch on: the custom domain goes first, then the apps of the project (own sites and the project-id app), never another project\'s', async () => {
    reset({ a: { preview_url: null, published_url: url('my-app') }, deployments: [{ id: 'dep-1', project_id: A, subdomain: 'my-app' }] });
    tables.custom_domains = [{ deployment_id: 'dep-1', user_id: 'owner' }, { deployment_id: 'dep-other', user_id: 'x' }];
    await withPurge(async () => {
        const r = await del();
        assert.deepEqual([r.status, r.body], [200, { success: true }]);
        assert.equal(events[0], 'domain:dep-1:owner');
        assert.deepEqual(events.slice(1).sort(), [`purge:${A}`, 'purge:my-app', 'purge:prev-0123abcd', 'purge:preview-0123abcd-012'].sort());
        assert.ok(!events.some((e) => e.includes(B) || e.includes('9999abcd') || e.includes('dep-other')));
    });
});

test('with the switch off nothing is asked of the proxy and no domain is touched', async () => {
    reset({ a: { preview_url: null, published_url: url('my-app') }, deployments: [{ id: 'dep-1', project_id: A, subdomain: 'my-app' }] });
    tables.custom_domains = [{ deployment_id: 'dep-1', user_id: 'owner' }];
    const proxy = appRef.locals.proxyAdmin; events.length = 0;
    appRef.locals.proxyAdmin = { configured: true, setEnabled: async () => {}, purgeApp: async (id) => { events.push(id); } };
    try { const r = await del(); assert.deepEqual([r.status, r.body], [200, { success: true }]); assert.deepEqual(events, []); } finally { appRef.locals.proxyAdmin = proxy; }
});

test('a site another project still uses is not purged', async () => {
    reset({ b: { github_repo: `app-${A}`, published_url: url('my-app') }, deployments: [{ id: 'dep-1', project_id: A, subdomain: 'my-app' }] });
    await withPurge(async () => {
        const r = await del(); assert.equal(r.status, 200);
        assert.ok(!events.includes('purge:my-app'), events.join(','));
    });
});

test('when the data cannot be removed the project is still deleted and the answer, log and report say "data"', async () => {
    reset({ a: { preview_url: null, published_url: url('my-app') }, deployments: [{ id: 'dep-1', project_id: A, subdomain: 'my-app' }] });
    await withPurge(async () => {
        purgeFails = 'my-app';
        const r = await del();
        assert.equal(r.status, 200); assert.deepEqual(r.body.cleanup.failed, ['data']); assert.deepEqual(ids(), [B]);
        assert.ok(reports.some((x) => x.flow === 'delete:cleanup' && !JSON.stringify(x).includes(A)));
    });
});

test('when ownership cannot be looked up no app data is removed on a guess', async () => {
    reset(); fail = (q) => (q.op === 'select' && q.filters.some((f) => f[0] === 'in' || f[0] === 'or') ? { code: '57014' } : null);
    await withPurge(async () => { await del(); assert.deepEqual(events, []); });
});

test('a custom address goes with the project: its certificate is asked to be removed and its row is deleted', async () => {
    process.env.FLY_API_TOKEN = 'FlyV1 fm2_test';
    try {
        reset({ a: { preview_url: null, published_url: url('my-app') }, deployments: [{ id: 'dep-a', project_id: A, subdomain: 'my-app' }] });
        tables.custom_domains = [{ id: 'cd-1', deployment_id: 'dep-a', user_id: 'owner', domain: 'www.shop.example', ssl_certificate_id: 'www.shop.example', verification_status: 'active' }];
        const r = await del();
        assert.equal(r.status, 200);
        assert.ok(calls.some((c) => c === 'DELETE sites/v1/apps/vibecoder-deploy/certificates/www.shop.example'), calls.join(' | '));
        assert.deepEqual(tables.custom_domains, []);
    } finally { delete process.env.FLY_API_TOKEN; }
});

test('the repo is queued for retry before the project row is deleted, and a refused repo delete still deletes the project', async () => {
    reset(); worker.status = 502; worker.body = '{"error":"Failed to delete repo"}';
    const order = [];
    fail = (q) => { if (q.table === 'vibebuild_repo_deletions' || (q.table === 'projects' && q.op === 'delete')) order.push({ table: q.table, op: q.op, payload: q.payload }); return null; };
    const r = await del();
    assert.equal(r.status, 200);
    assert.deepEqual(order.map((o) => `${o.table}:${o.op}`), ['vibebuild_repo_deletions:upsert', 'projects:delete']);
    assert.deepEqual(order[0].payload.map((x) => [x.repo_name, x.project_id]), [[`app-${A}`, A]]);
    assert.deepEqual(ids(), [B]);
});

test('a failed queue write never blocks the delete', async () => {
    reset();
    fail = (q) => (q.table === 'vibebuild_repo_deletions' ? { code: '42P01', message: 'relation does not exist' } : null);
    const r = await del();
    assert.deepEqual([r.status, r.body], [200, { success: true }]);
    assert.deepEqual(ids(), [B]);
});
