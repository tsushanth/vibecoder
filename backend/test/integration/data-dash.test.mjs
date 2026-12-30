// Dashboards from a spreadsheet end to end through the real routers. The worker and the deploy server are fakes; nothing reaches a
// database or a model provider.
import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');
const { writeZip } = await import('../../lib/zipKit.js');

const OWNER = 'owner-1', STRANGER = 'stranger-2';
const DASH = '88888888-8888-4888-8888-888888888888';
const APP = '99999999-9999-4999-8999-999999999999';
const NOREPO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const mk = (files) => writeZip(Object.entries(files).map(([p, d]) => ({ path: p, data: Buffer.from(d) }))).toString('base64');
const spec = { version: 1, title: 'Sales', theme: 'light', kpis: [], charts: [{ type: 'bar', title: 'By region', x: 'Region', agg: 'count', limit: 20 }] };
const data = { version: 1, name: 'sales.csv', columns: [{ name: 'Region', type: 'text' }], rows: [['West'], ['East']] };
const bundles = { 'repo-dash': mk({ 'dashboard.json': JSON.stringify(spec), 'data.json': JSON.stringify(data), 'index.html': '<!doctype html>' }), 'repo-app': mk({ 'index.html': '<!doctype html>' }) };
const rows = {
    [DASH]: { id: DASH, title: 'Sales', creator_id: OWNER, is_public: true, github_repo: 'repo-dash', updated_at: 't1', preview_url: 'https://prev-dash.vibebuild.cc', published_url: 'https://sales.vibebuild.cc' },
    [APP]: { id: APP, title: 'App', creator_id: OWNER, is_public: false, github_repo: 'repo-app', updated_at: 't1' },
    [NOREPO]: { id: NOREPO, title: 'Old', creator_id: OWNER, is_public: false, github_repo: null, updated_at: 't1', bundle: bundles['repo-app'] },
};
const emitted = [], updates = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { emitted.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'projects' && q.op === 'update') { updates.push({ id: eqOf(q, 'id'), ...q.payload }); return { data: null, error: null }; }
    if (q.table === 'projects' && q.single) { const r = rows[eqOf(q, 'id')]; return r ? { data: r, error: null } : { data: null, error: { code: 'PGRST116' } }; }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => {
    t = String(t);
    if (t.startsWith('tok-')) return { data: { user: { id: t.slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null };
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
};
const { default: dashRouter, dashboardFromBundle, isDashboardBundle } = await import('../../routes/dataDash.routes.js');
const { default: slidesRouter } = await import('../../routes/slides.routes.js');
const { _resetUserWindow } = await import('../../routes/codeAccess.routes.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');

const realFetch = globalThis.fetch;
let srv, calls, refreshReply;
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        calls.push({ host: u.hostname, path: u.pathname, secret: o.headers?.['x-worker-secret'], body: o.body ? JSON.parse(o.body) : null });
        if (u.pathname.startsWith('/bundle/')) { const b = bundles[decodeURIComponent(u.pathname.slice(8))]; return new Response(JSON.stringify(b ? { bundle: b } : {}), { status: b ? 200 : 404, headers: { 'content-type': 'application/json' } }); }
        if (u.pathname === '/data-dash/refresh') return refreshReply();
        if (u.pathname === '/deploy') return new Response('{}', { status: 200 });
        throw new Error('unexpected outbound ' + u.hostname + u.pathname);
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '10mb' })); app.use('/api/projects', slidesRouter); app.use('/api/projects', dashRouter);
    app.use((req, res) => res.status(404).json({ fallthrough: true }));
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => {
    calls = []; emitted.length = 0; updates.length = 0; _resetUserWindow(); _clearAuthCache(); delete process.env.DATA_DASH_ENABLED;
    refreshReply = () => new Response(JSON.stringify({ success: true, commitSha: 'b'.repeat(40), bundle: 'TkVXQlVORExF', bundleSize: 9, charts: 1, dropped: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
});

let ipN = 0;
const quiet = async (fn) => { const e = console.error, w = console.warn, l = console.log; console.error = () => {}; console.warn = () => {}; console.log = () => {}; try { return await fn(); } finally { console.error = e; console.warn = w; console.log = l; } };
const req = (method, p, token, body) => quiet(() => realFetch(`${srv.base}/api/projects${p}`, { method, headers: { 'content-type': 'application/json', 'X-Forwarded-For': `10.7.0.${++ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body && { body: JSON.stringify(body) }) }));
const file = (text, name = 'april.csv') => ({ dataFile: { name, data: Buffer.from(text).toString('base64') } });

test('switch off: both paths fall through, nothing is read or contacted; /modes says dataDash false', async () => {
    for (const [m, p] of [['GET', `/${DASH}/dashboard`], ['POST', `/${DASH}/data`]]) {
        const r = await req(m, p, `tok-${OWNER}`, m === 'POST' ? file('Region\nWest\n') : undefined);
        assert.equal(r.status, 404);
        assert.deepEqual(await r.json(), { fallthrough: true });
    }
    assert.equal(calls.length, 0);
    assert.deepEqual(await (await req('GET', '/modes')).json(), { slides: false, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: false });
    process.env.DATA_DASH_ENABLED = 'true';
    assert.equal((await (await req('GET', '/modes')).json()).dataDash, true);
});

test('info: the owner learns whether a project is a dashboard; nobody else does', async () => {
    process.env.DATA_DASH_ENABLED = 'true';
    assert.deepEqual(await (await req('GET', `/${DASH}/dashboard`, `tok-${OWNER}`)).json(), { success: true, isDashboard: true, title: 'Sales', rows: 2, columns: 1, charts: 1, dataName: 'sales.csv' });
    assert.deepEqual(await (await req('GET', `/${APP}/dashboard`, `tok-${OWNER}`)).json(), { success: true, isDashboard: false });
    assert.equal((await req('GET', `/${DASH}/dashboard`, `tok-${STRANGER}`)).status, 404); // listed, but the data is the owner's
    assert.equal((await req('GET', `/${DASH}/dashboard`)).status, 401);
});

test('refresh: the file is parsed here, the worker gets typed rows, the bundle is saved and the preview redeployed', async () => {
    process.env.DATA_DASH_ENABLED = 'true';
    const r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, file('Region,Revenue\nSouth,"1,200"\nWest,80\n'));
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.deepEqual([body.success, body.rows, body.charts, body.dropped, body.bundle, body.previewUrl], [true, 2, 1, 0, 'TkVXQlVORExF', 'https://prev-dash.vibebuild.cc']);
    const w = calls.find((c) => c.path === '/data-dash/refresh');
    assert.equal(w.secret, 'test-worker-secret');
    assert.equal(w.body.repoName, 'repo-dash');
    assert.deepEqual(w.body.data, { version: 1, name: 'april.csv', columns: [{ name: 'Region', type: 'text' }, { name: 'Revenue', type: 'number' }], rows: [['South', 1200], ['West', 80]] });
    assert.deepEqual(updates.map((u) => [u.id, u.bundle, u.published_commit]), [[DASH, 'TkVXQlVORExF', 'b'.repeat(40)]]);
    assert.ok(calls.some((c) => c.path === '/deploy' && c.body.subdomain === 'prev-dash'));
    const ev = emitted.find((e) => e.event === 'data_dash');
    assert.deepEqual({ ...ev.props, internal: undefined, source: undefined }, { dash_action: 'refresh', dash_result: 'ok', rows_bucket: '1-100', chart_count: 1, internal: undefined, source: undefined });
});

test('refresh refusals: bad files never reach the worker; worker answers become clear codes', async () => {
    process.env.DATA_DASH_ENABLED = 'true';
    let r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, file('x', 'notes.pdf'));
    assert.deepEqual([r.status, (await r.json()).code], [400, 'data_type']);
    r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, file('only,a,header\n'));
    const empty = await r.json();
    assert.deepEqual([r.status, empty.code, empty.error], [400, 'data_empty', 'No rows were found. The first row should hold the column names.']);
    r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, { dataFile: { name: 'big.csv', data: 'A'.repeat(7_000_000) } });
    assert.deepEqual([r.status, (await r.json()).code], [413, 'data_too_large']);
    assert.equal(calls.filter((c) => c.path === '/data-dash/refresh').length, 0);
    assert.ok(emitted.some((e) => e.event === 'data_dash' && e.props.dash_result === 'data_type'));

    refreshReply = () => new Response('{"code":"columns_changed"}', { status: 409, headers: { 'content-type': 'application/json' } });
    r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, file('Other\nx\n'));
    assert.deepEqual([r.status, (await r.json()).code], [409, 'columns_changed']);
    refreshReply = () => new Response('{}', { status: 429, headers: { 'content-type': 'application/json' } });
    r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, file('Region\nx\n'));
    assert.deepEqual([r.status, r.headers.get('retry-after'), (await r.json()).code], [503, '10', 'busy']);
    refreshReply = () => new Response('oops', { status: 500 });
    r = await req('POST', `/${DASH}/data`, `tok-${OWNER}`, file('Region\nx\n'));
    assert.deepEqual([r.status, (await r.json()).code], [502, 'save_failed']);
    assert.equal(updates.length, 0, 'nothing saved on any failure');

    assert.equal((await req('POST', `/${DASH}/data`, `tok-${STRANGER}`, file('Region\nx\n'))).status, 404);
    assert.equal((await req('POST', `/${DASH}/data`, undefined, file('Region\nx\n'))).status, 401);
    r = await req('POST', `/${NOREPO}/data`, `tok-${OWNER}`, file('Region\nx\n'));
    assert.deepEqual([r.status, (await r.json()).code], [409, 'not_a_dashboard']);
});

test('bundle helpers', () => {
    assert.equal(dashboardFromBundle(bundles['repo-dash']).spec.title, 'Sales');
    assert.equal(dashboardFromBundle(bundles['repo-app']).code, 'not_a_dashboard');
    assert.equal(dashboardFromBundle('bm90IGEgemlw').code, 'unreadable_bundle');
    assert.equal(isDashboardBundle(bundles['repo-dash']), true);
    assert.equal(isDashboardBundle('bm90IGEgemlw'), false);
    assert.equal(isDashboardBundle(mk({ 'dashboard.json': '{', 'data.json': '{}' })), false);
});
