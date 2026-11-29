import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// Publish reads the newest files from the worker. When the worker says it is busy, publish must say "try again"
// instead of silently shipping the older copy stored in the database. Other worker failures keep the old fallback.
const writes = [];
stubSupabase(supabase, (q) => {
    if (q.op !== 'select') writes.push({ table: q.table, op: q.op });
    if (q.table === 'users' && q.op === 'select') return { data: { email: null }, error: null };
    if (q.table === 'deployments' && q.op === 'select' && q.single) return { data: null, error: { code: 'PGRST116' } };
    if (q.table === 'projects' && q.op === 'select' && q.single) return { data: { bundle: 'T0xE', creator_id: 'device-1', github_repo: 'app-p1', preview_url: null }, error: null };
    return { data: null, error: null };
});
const { default: deployRouter } = await import('../../routes/deploy.routes.js');

const realFetch = globalThis.fetch; let srv; let deployed = []; let worker = () => new Response('{}', { status: 200 });
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.hostname === 'worker.test') return Promise.resolve().then(() => worker());
        deployed.push({ path: u.pathname, bundle: JSON.parse(opts.body || '{}').bundle });
        return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const app = express(); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.use('/api/deploy', deployRouter);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const quiet = async (fn) => { const o = { l: console.log, w: console.warn, e: console.error }; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { console.log = o.l; console.warn = o.w; console.error = o.e; } };
const publish = () => quiet(() => realFetch(`${srv.base}/api/deploy/p1/deploy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'device-1', subdomain: 'my-app' }) }));
const reset = () => { writes.length = 0; deployed = []; };

for (const status of [503, 429]) {
    test(`worker says busy (${status}): publish answers 503 busy with Retry-After, deploys nothing and writes nothing`, async () => {
        reset(); worker = () => new Response(JSON.stringify({ error: 'Busy', code: 'busy' }), { status });
        const r = await publish(); const body = await r.json();
        assert.equal(r.status, 503); assert.equal(body.code, 'busy'); assert.ok(r.headers.get('retry-after'));
        assert.deepEqual(deployed, []); assert.deepEqual(writes, []);
    });
}

for (const [name, w] of [['404', () => new Response('{}', { status: 404 })], ['500', () => new Response('{}', { status: 500 })], ['network error', () => { throw new Error('down'); }]]) {
    test(`worker answer ${name}: unchanged behaviour, publishes the stored copy`, async () => {
        reset(); worker = w;
        const r = await publish(); await r.text();
        assert.equal(r.status, 200); assert.deepEqual(deployed.map((d) => d.bundle), ['T0xE']);
    });
}

test('worker answers 200: the newest files are published', async () => {
    reset(); worker = () => new Response(JSON.stringify({ bundle: 'TkVX' }), { status: 200 });
    const r = await publish(); await r.text();
    assert.equal(r.status, 200); assert.deepEqual(deployed.map((d) => d.bundle), ['TkVX']);
});
