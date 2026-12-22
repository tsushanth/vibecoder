import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// Account deletion removes the private GitHub repos, the preview screenshots and the stored app keys, in a safe order:
// outside data first (a failure stops the request with the rows intact), database rows next, the login LAST. All external calls are mocks.
const USER = 'user-1'; const P1 = '0123abcd-0123-4abc-8def-0123456789ab'; const P2 = '9999abcd-0123-4abc-8def-0123456789ab';
const order = []; const seen = []; let failTable = null; let projectsSelectError = null; let deploymentsSelectError = null; let ownershipError = null; let sharedRepo = null;
const queued = []; const updates = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'vibebuild_repo_deletions') { queued.push({ op: q.op, payload: q.payload, at: order.length }); return { data: null, error: null }; }
    if (q.op === 'update') updates.push({ table: q.table, payload: q.payload, at: order.length });
    if (q.op === 'delete') { order.push(`db:${q.table}`); seen.push({ table: q.table, filters: q.filters }); if (failTable === q.table) return { data: null, error: { message: 'nope' } }; }
    const lookup = q.filters.some((f) => f[0] === 'or' || (f[0] === 'in' && f[1] !== 'project_id'));   // lib/deletionTargets.js
    if (q.op === 'select' && lookup && ownershipError) return { data: null, error: ownershipError };
    if (sharedRepo && q.filters.some((f) => f[0] === 'in' && f[1] === 'github_repo')) return { data: [{ id: 'somebody-else', github_repo: sharedRepo }], error: null };
    if (q.table === 'deployments' && q.op === 'select' && !lookup && deploymentsSelectError) return { data: null, error: deploymentsSelectError };
    if (q.table === 'projects' && q.op === 'select') return projectsSelectError ? { data: null, error: projectsSelectError } : { data: [{ id: P1, preview_url: null, github_repo: `app-${P1}` }, { id: P2, preview_url: null, github_repo: null }], error: null };
    if (q.table === 'deployments' && q.op === 'select') return { data: [{ project_id: P1, subdomain: 'my-app' }], error: null };
    return { data: null, error: null };
});
// the real login deletion is a mock too
const authDeletes = [];
const fakeAdmin = { auth: { admin: { deleteUser: async (id) => { order.push('auth:deleteUser'); authDeletes.push(id); return { error: null }; } } } };
const { createAuthRouter } = await import('../../routes/auth.routes.js');
const reporter = await import('../../lib/failureReporter.js');
const reports = []; reporter._setSink((r) => reports.push(r));

const realFetch = globalThis.fetch; let srv;
const worker = []; let workerStatus = 200; let workerThrows = false; let workerBody = '{"success":true}';
const removed = []; let storageError = null;
const store = { [P1]: ['KEY_A'], 'my-app': ['KEY_A'] }; let proxyDown = false; const keyDeletes = [];
const proxy = {
    configured: true,
    setEnabled: async () => {},
    listSecrets: async (id) => { if (proxyDown) throw Object.assign(new Error('x'), { code: 'unreachable' }); if (!(id in store)) throw Object.assign(new Error('x'), { code: 'unknown_app', status: 404 }); order.push('keys:list'); return store[id].map((name) => ({ name })); },
    deleteSecret: async (id, name) => { order.push('keys:delete'); keyDeletes.push(`${id}/${name}`); },
    purgeApp: async (id) => { if (purgeDown) throw Object.assign(new Error('x'), { code: 'files_not_removed' }); order.push('data:purge'); purged.push(id); },
};
const purged = []; let purgeDown = false;
const storage = { from: (b) => ({ remove: async (paths) => { order.push('shots:remove'); if (storageError) return { data: null, error: storageError }; removed.push({ b, paths }); return { data: [], error: null }; } }) };
const logs = [];

before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.origin === 'http://worker.test:3456') {
            order.push('github:delete'); worker.push({ method: opts.method, path: u.pathname, secret: opts.headers?.['x-worker-secret'] });
            if (workerThrows) return Promise.reject(new Error('ECONNREFUSED'));
            return Promise.resolve(new Response(workerBody, { status: workerStatus }));
        }
        return Promise.resolve(new Response('{}', { status: 200 })); // deploy server
    };
    const { deleteAccountExternalData } = await import('../../lib/accountCleanup.js');
    const app = express(); app.use(express.json()); app.locals.proxyAdmin = proxy;
    app.use('/api/auth', createAuthRouter({
        verifyUser: async () => USER,
        admin: fakeAdmin,
        externalCleanup: (args) => deleteAccountExternalData({ ...args, storage, log: (m) => logs.push(m) }),
    }));
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const reset = () => { seen.length = 0; failTable = null; order.length = 0; worker.length = 0; removed.length = 0; keyDeletes.length = 0; logs.length = 0; workerStatus = 200; workerThrows = false; workerBody = '{"success":true}'; storageError = null; proxyDown = false; projectsSelectError = null; deploymentsSelectError = null; ownershipError = null; sharedRepo = null; authDeletes.length = 0; reports.length = 0; };
const del = async () => { const log = console.log; const warn = console.warn; console.log = console.warn = () => {}; try { return await realFetch(`${srv.base}/api/auth/account`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' }); } finally { console.log = log; console.warn = warn; } };

test('happy path (a repo the worker reports as already gone is a 200 too): repos, screenshots and keys are removed for every project, before any row, and all calls are the mocked ones', async () => {
    reset(); const r = await del(); assert.equal(r.status, 200); await r.text();
    assert.deepEqual(worker.map((w) => `${w.method} ${w.path}`).sort(), [`DELETE /repo/app-${P1}`, `DELETE /repo/app-${P2}`].sort());   // P2 had no saved repo name: found by its id
    assert.ok(worker.every((w) => w.secret === process.env.WORKER_SECRET));
    assert.deepEqual(removed, [{ b: 'project-assets', paths: [`thumbnails/${P1}.jpg`, `thumbnails/${P2}.jpg`] }]);
    assert.deepEqual(keyDeletes.sort(), [`${P1}/KEY_A`, 'my-app/KEY_A']);
    const firstRow = order.findIndex((o) => o.startsWith('db:'));
    for (const step of ['github:delete', 'shots:remove', 'keys:delete']) assert.ok(order.lastIndexOf(step) < firstRow, `${step} runs before any row is deleted`);
});

test('a build server that cannot be reached stops the request before any row or the login is touched, and a retry can run again', async () => {
    reset(); workerThrows = true;
    let r = await del(); const body = await r.json();
    assert.equal(r.status, 500); assert.deepEqual(body.failed, ['github']);
    assert.ok(!order.some((o) => o.startsWith('db:') || o.startsWith('auth:')), order.join(','));
    reset(); r = await del(); assert.equal(r.status, 200); await r.text();   // retry succeeds
});

test('a recorded repo the build server does not find does not hold the account deletion back, and is not reported as a clean success', async () => {
    reset(); workerBody = '{"success":true,"deleted":false,"alreadyGone":true}';
    const r = await del(); const body = await r.json();
    assert.equal(r.status, 200); assert.deepEqual(body.cleanup, { failed: ['github_not_found'], kept: 0 }); assert.deepEqual(authDeletes, [USER]);
});

for (const status of [502, 404]) {
    test(`a repo the build server answers ${status} for does not hold the account deletion back, and is not reported as a clean success`, async () => {
        reset(); workerStatus = status;
        const r = await del(); const body = await r.json();
        assert.equal(r.status, 200); assert.deepEqual(body.cleanup, { failed: ['github'], kept: 0 });
        assert.notEqual(body.message, 'Account deleted successfully');
        assert.deepEqual(authDeletes, [USER]); assert.ok(order.includes('db:projects') && order.includes('shots:remove') && order.includes('keys:delete'));
        assert.ok(logs.some((m) => m.includes(`http_${status}`)));
        assert.ok(reports.some((x) => x.flow === 'delete:cleanup' && x.context.failed === 'github'), JSON.stringify(reports));
    });
}

test('a screenshot-storage failure and a key-vault outage each stop the request with rows intact', async () => {
    reset(); storageError = { statusCode: '500' };
    let r = await del(); let body = await r.json(); assert.equal(r.status, 500); assert.deepEqual(body.failed, ['screenshots']); assert.ok(!order.some((o) => o.startsWith('db:')));
    reset(); proxyDown = true;
    r = await del(); body = await r.json(); assert.equal(r.status, 500); assert.deepEqual(body.failed, ['keys']); assert.ok(!order.some((o) => o.startsWith('db:')));
});

test('when the project list cannot be read nothing is deleted anywhere', async () => {
    reset(); projectsSelectError = { message: 'down' };
    const r = await del(); const body = await r.json(); assert.equal(r.status, 500); assert.deepEqual(body.failed, ['projects']);
    assert.deepEqual(order, []); assert.deepEqual(worker, []);
});

test('failure logs carry counts and codes only: no user id, project id, repo name or key name', async () => {
    reset(); workerStatus = 502; storageError = { statusCode: '500' }; proxyDown = true;
    const r = await del(); const body = await r.json(); assert.deepEqual(body.failed, ['screenshots', 'keys']);
    assert.ok(logs.length >= 3);
    for (const m of logs) for (const secret of [USER, P1, P2, 'my-app', 'KEY_A', 'app-']) assert.ok(!m.includes(secret), `${secret} in: ${m}`);
});

test('the login is deleted LAST, after the external data and every database row; a failed step means it is not deleted at all', async () => {
    reset(); let r = await del(); await r.text();
    assert.equal(r.status, 200); assert.deepEqual(authDeletes, [USER]);
    assert.equal(order[order.length - 1], 'auth:deleteUser');
    assert.ok(order.lastIndexOf('github:delete') < order.indexOf('db:projects'));
    reset(); workerThrows = true; r = await del(); await r.text();
    assert.equal(r.status, 500); assert.deepEqual(authDeletes, []);
});

test('a failed read of the deployment rows stops the request with everything intact', async () => {
    reset(); deploymentsSelectError = { message: 'down' };
    const r = await del(); const body = await r.json();
    assert.equal(r.status, 500); assert.deepEqual(body.failed, ['deployments']); assert.deepEqual(order, []);
});

test('when ownership cannot be checked nothing is removed anywhere and the account is kept for a retry', async () => {
    reset(); ownershipError = { code: '57014' };
    const r = await del(); const body = await r.json();
    assert.equal(r.status, 500); assert.deepEqual(body.failed, ['ownership']); assert.deepEqual(order, []); assert.deepEqual(authDeletes, []);
});

test('must NOT delete: a repo another person\'s project also records; the account is deleted and the answer says something was kept', async () => {
    reset(); sharedRepo = `app-${P1}`;
    const r = await del(); const body = await r.json();
    assert.equal(r.status, 200); assert.deepEqual(body.cleanup, { failed: [], kept: 1 });
    assert.deepEqual(worker.map((w) => w.path), [`/repo/app-${P2}`]);
});

test('ratings (the person\'s own and those on their apps) and the device token row are removed, before the login', async () => {
    reset(); const r = await del(); assert.equal(r.status, 200); await r.text();
    assert.equal(order.filter((o) => o === 'db:project_feedback').length, 2);
    assert.ok(order.includes('db:push_tokens'));
    assert.ok(order.lastIndexOf('db:project_feedback') < order.indexOf('db:projects'), 'ratings of the apps go while the project list can still be read');
    assert.ok(order.lastIndexOf('db:push_tokens') < order.indexOf('auth:deleteUser'));
    assert.deepEqual(seen.filter((q) => q.table === 'project_feedback').map((q) => q.filters), [[['eq', 'user_id', USER]], [['in', 'project_id', [P1, P2]]]]);
    assert.deepEqual(seen.filter((q) => q.table === 'push_tokens').map((q) => q.filters), [[['eq', 'user_id', USER]]]);
});

test('a ratings or token row that cannot be deleted keeps the login, so the deletion can be retried', async () => {
    for (const table of ['project_feedback', 'push_tokens']) {
        reset(); failTable = table;
        const r = await del(); const body = await r.json();
        assert.equal(r.status, 500); assert.ok(body.failed.includes(table)); assert.deepEqual(authDeletes, []);
    }
});

test('with APP_DATA_PURGE on, the apps of every project and their sites are purged before any row is deleted; with it off nothing is purged', async () => {
    reset(); purged.length = 0;
    let r = await del(); assert.equal(r.status, 200); await r.text();
    assert.deepEqual(purged, []);
    reset(); purged.length = 0; process.env.APP_DATA_PURGE = 'on';
    try {
        r = await del(); assert.equal(r.status, 200); await r.text();
        assert.deepEqual(purged.sort(), [P1, P2, 'my-app', 'prev-0123abcd', 'prev-9999abcd', 'preview-0123abcd-012', 'preview-9999abcd-012'].sort());
        const firstRow = order.findIndex((o) => o.startsWith('db:'));
        assert.ok(order.lastIndexOf('data:purge') < firstRow, 'data is purged before any row is deleted');
    } finally { delete process.env.APP_DATA_PURGE; }
});

test('with APP_DATA_PURGE on, a purge that fails stops the request before any row is touched, so a retry can run again', async () => {
    reset(); purged.length = 0; purgeDown = true; process.env.APP_DATA_PURGE = 'on';
    try {
        const r = await del(); const body = await r.json();
        assert.equal(r.status, 500); assert.deepEqual(body.failed, ['data']);
        assert.equal(order.some((o) => o.startsWith('db:')), false); assert.deepEqual(authDeletes, []);
    } finally { delete process.env.APP_DATA_PURGE; purgeDown = false; }
});

test('the repos are queued for retry before anything is deleted, and a refused repo delete still deletes the account', async () => {
    reset(); queued.length = 0; workerStatus = 502; workerBody = '{"error":"Failed to delete repo"}';
    const r = await del(); assert.equal(r.status, 200); await r.text();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].op, 'upsert');
    assert.equal(queued[0].at, 0, 'queued before any delete call');
    assert.deepEqual(queued[0].payload.map((x) => x.repo_name).sort(), [`app-${P1}`, `app-${P2}`].sort());
    assert.ok(order.includes('db:projects') && order.includes('auth:deleteUser'));
});

test('every other row tied to the person goes before the users row, and forks by others are unlinked before the projects are deleted', async () => {
    reset(); updates.length = 0;
    const r = await del(); assert.equal(r.status, 200); await r.text();
    const usersAt = order.indexOf('db:users');
    for (const t of ['project_likes', 'subscription_usage', 'user_subscriptions', 'next_step_notifications', 'vibebuild_autopilot_proposals', 'vibebuild_autopilot_settings', 'chat_identities', 'chat_app_active', 'user_emails', 'payout_requests', 'stripe_accounts', 'custom_domains', 'creator_earnings']) {
        const at = order.indexOf(`db:${t}`);
        assert.ok(at >= 0 && at < usersAt, `${t} deleted before users`);
    }
    assert.ok(!order.includes('db:offer_grants'), 'uuid-only tables are skipped for a non-uuid id');
    assert.deepEqual(seen.filter((q) => q.table === 'coin_transactions').map((q) => q.filters), [[['in', 'project_id', [P1, P2]]], [['eq', 'user_id', USER]], [['eq', 'creator_id', USER]]]);
    const unlink = updates.find((u) => u.table === 'projects');
    assert.deepEqual(unlink?.payload, { parent_project_id: null });
    assert.ok(unlink.at < order.indexOf('db:projects'), 'forks unlinked before the projects go');
});

test('a leftover row that cannot be deleted keeps the login, so the deletion can be retried', async () => {
    reset(); failTable = 'user_subscriptions';
    const r = await del(); const body = await r.json();
    assert.equal(r.status, 500); assert.ok(body.failed.includes('user_subscriptions')); assert.deepEqual(authDeletes, []);
});
