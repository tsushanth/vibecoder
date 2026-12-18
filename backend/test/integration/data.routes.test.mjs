import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cors from 'cors';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
import { ProxyAdminError } from '../../services/proxyAdmin.js';
const { supabase } = await import('../../config/database.js');
const { createDataRouter, EXPORT_MAX_ROWS } = await import('../../routes/data.routes.js');
const { toCsv, csvCell } = await import('../../lib/dataExport.js');

const PID = '11111111-2222-3333-4444-555555555555';
const NODEP = 'dddddddd-2222-3333-4444-555555555555';
const OTHERS = 'eeeeeeee-2222-3333-4444-555555555555';
const ROW = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const projects = {
    [PID]: { id: PID, creator_id: 'owner-1', preview_url: 'https://prev-11111111.vibebuild.cc', published_url: 'https://my-app.vibebuild.cc' },
    [NODEP]: { id: NODEP, creator_id: 'owner-1', preview_url: 'https://somebody-elses.vibebuild.cc', published_url: 'https://victim-site.vibebuild.cc' }, // stored addresses that are not this project's own
    [OTHERS]: { id: OTHERS, creator_id: 'someone-else', preview_url: null, published_url: null },
};
const deployments = [{ project_id: PID, user_id: 'owner-1', subdomain: 'my-app', status: 'active' }, { project_id: PID, user_id: 'owner-1', subdomain: 'old-app', status: 'deleted' }];
let lookups = 0;
stubSupabase(supabase, (q) => {
    lookups++;
    if (q.table === 'projects') { const row = projects[eqOf(q, 'id')]; return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } }; }
    if (q.table === 'deployments') return { data: deployments.filter((d) => d.project_id === eqOf(q, 'project_id') && d.user_id === eqOf(q, 'user_id')), error: null };
    return { data: null, error: null };
});
const tokens = { 'tok-owner': 'owner-1', 'tok-other': 'other-2' };
const verifyUser = async (req) => tokens[(req.headers.authorization || '').replace('Bearer ', '')] || null;

const calls = []; let behavior = {}; const emitted = []; const logs = []; let on = true;
const T = (name, access, extra = {}) => ({ name, access, rows: 3, viewable: access !== 'owner' && access !== 'private', columns: [{ name: 'id', type: 'uuid' }, { name: 'note', type: 'text' }], ...extra });
const proxyAdmin = {
    configured: true,
    async getData(app) { calls.push(['getData', app]); if (behavior.getData) return behavior.getData(app); return { version: 1, tables: [T('posts', 'public_read'), T('diary', 'owner')] }; },
    async getDataPage(app, table, o) { calls.push(['page', app, table, o.offset, o.limit, o.cut]); if (behavior.page) return behavior.page(app, table, o); return { columns: [{ name: 'id', type: 'uuid' }, { name: 'note', type: 'text' }], rows: [{ id: ROW, note: 'hello' }], hasMore: false }; },
    async deleteDataRow(app, table, id) { calls.push(['deleteRow', app, table, id]); if (behavior.del) return behavior.del(); return { deleted: 1 }; },
    async deleteDataPerson(app, table, id) { calls.push(['deletePerson', app, table, id]); return { rows: 4, files: 1 }; },
};
let srv;
before(async () => {
    const app = express();
    app.use('/api/projects/:id/data', cors({ origin: ['https://vibebuild.cc'] }), createDataRouter({ supabase, verifyUser, proxyAdmin, events: { emit: (n, p) => emitted.push([n, p]) }, log: (...a) => logs.push(a.join(' ')), maxPerMinute: 1000, enabled: () => on }));
    app.use('/api/limited/:id/data', createDataRouter({ supabase, verifyUser, proxyAdmin, maxPerMinute: 3, log: () => {}, enabled: () => true }));
    srv = await listen(app);
});
after(() => srv.close());
const reset = () => { calls.length = 0; behavior = {}; emitted.length = 0; logs.length = 0; lookups = 0; on = true; };
const req = (method, path, { token = 'tok-owner', base = 'projects' } = {}) => fetch(`${srv.base}/api/${base}/${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });

test('switched off: every route answers 404 and nothing is looked up or sent', async () => {
    reset(); on = false;
    for (const [m, p] of [['GET', `${PID}/data`], ['GET', `${PID}/data/posts`], ['GET', `${PID}/data/posts/export`], ['DELETE', `${PID}/data/posts/rows/${ROW}`]]) assert.equal((await req(m, p)).status, 404, p);
    assert.deepEqual(calls, []); assert.equal(lookups, 0);
});

test('no token or a bad token is 401 and nothing reaches the proxy; another person is 403; a userId in the query changes nothing', async () => {
    reset();
    assert.equal((await req('GET', `${PID}/data`, { token: null })).status, 401);
    assert.equal((await req('GET', `${PID}/data`, { token: 'bogus' })).status, 401);
    assert.equal(calls.length, 0); assert.equal(lookups, 0);
    assert.equal((await req('GET', `${PID}/data?userId=owner-1`, { token: 'tok-other' })).status, 403);
    assert.equal((await req('GET', `${OTHERS}/data`)).status, 403);
    assert.equal((await req('GET', `nope-nope-nope/data`)).status, 404);
    assert.deepEqual(calls, []);
});

test('answers are never cached, never sniffed, and carry no cookie', async () => {
    reset(); const r = await req('GET', `${PID}/data`);
    assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('set-cookie'), null);
});

test('a peek (does the card show?) answers the same but is not counted as the panel being opened', async () => {
    reset();
    const r = await req('GET', `${PID}/data?peek=1`);
    assert.equal(r.status, 200); assert.equal((await r.json()).tables.length, 2);
    assert.deepEqual(emitted, []);
});

test('overview: the published app by default, the preview on request, tables as the proxy reports them; one measured event with a count only', async () => {
    reset();
    const r = await req('GET', `${PID}/data`); const b = await r.json();
    assert.equal(r.status, 200); assert.deepEqual([b.target, b.available], ['published', ['published', 'preview']]);
    assert.deepEqual(b.tables.map((t) => [t.name, t.access, t.rows, t.viewable]), [['posts', 'public_read', 3, true], ['diary', 'owner', 3, false]]);
    assert.deepEqual(calls, [['getData', 'my-app']]);
    assert.deepEqual(emitted.map(([n, p]) => [n, p.userId, p.props]), [['data_panel_opened', 'owner-1', { source: 'api', count: 2 }]]);
    calls.length = 0; await req('GET', `${PID}/data?app=preview`); assert.deepEqual(calls, [['getData', 'prev-11111111']]);
    assert.equal((await req('GET', `${PID}/data?app=other`)).status, 400);
});

test('an address stored on the project that is not its own is never used to reach an app', async () => {
    reset(); const r = await req('GET', `${NODEP}/data`); const b = await r.json();
    assert.equal(r.status, 200); assert.deepEqual([b.available, b.tables], [[], []]); assert.deepEqual(calls, []);
    assert.equal((await req('GET', `${NODEP}/data/posts`)).status, 404);
});

test('an app that never collected anything gives an empty list, not an error', async () => {
    reset(); behavior.getData = () => { throw new ProxyAdminError(404, 'no_schema'); };
    const r = await req('GET', `${PID}/data`); assert.deepEqual([r.status, (await r.json()).tables], [200, []]);
    behavior.getData = () => { throw new ProxyAdminError(404, 'unknown_app'); };
    assert.deepEqual((await (await req('GET', `${PID}/data`)).json()).tables, []);
});

test('rows: 50 a page from the page number, with checked names; refusals pass through; failures say nothing about why', async () => {
    reset();
    const r = await req('GET', `${PID}/data/posts?page=3`); const b = await r.json();
    assert.equal(r.status, 200); assert.deepEqual([b.page, b.pageSize, b.hasMore, b.rows], [3, 50, false, [{ id: ROW, note: 'hello' }]]);
    assert.deepEqual(calls, [['page', 'my-app', 'posts', 150, 50, undefined]]);
    calls.length = 0;
    for (const bad of ['Posts', 'a-b', '..%2Fx', 'posts%22%3B%20drop', `${'a'.repeat(50)}`]) assert.equal((await req('GET', `${PID}/data/${bad}`)).status, 404, bad);
    for (const bad of ['-1', '2000', 'x', '1.5', '']) assert.equal((await req('GET', `${PID}/data/posts?page=${bad}`)).status, 400, bad);
    assert.deepEqual(calls, []);
    behavior.page = () => { throw new ProxyAdminError(403, 'not_viewable'); };
    assert.deepEqual([(await req('GET', `${PID}/data/diary`)).status], [403]);
    behavior.page = () => { throw new ProxyAdminError(0, 'unreachable'); };
    const f = await req('GET', `${PID}/data/posts`); assert.deepEqual([f.status, await f.json()], [502, { error: 'data_unavailable' }]);
    assert.ok(logs.every((l) => !l.includes('hello')));
});

test('csv export: an attachment, no sniffing, cells that a spreadsheet would run as formulas are text, and nothing else is changed', async () => {
    reset();
    behavior.page = () => ({ columns: [{ name: 'id', type: 'uuid' }, { name: 'note', type: 'text' }, { name: 'qty', type: 'integer' }], hasMore: false, rows: [
        { id: ROW, note: '=HYPERLINK("http://evil.example","x")', qty: '-5' }, { id: ROW, note: '+1+1', qty: 'abc' }, { id: ROW, note: '@SUM(A1)', qty: '3' }, { id: ROW, note: '\t=1', qty: null },
        { id: ROW, note: '-2+3', qty: '7' }, { id: ROW, note: 'say "hi", ok', qty: '1' }, { id: ROW, note: 'two\nlines', qty: '1' }, { id: ROW, note: '<img src=x onerror=alert(1)>', qty: '1' },
    ] });
    const r = await req('GET', `${PID}/data/posts/export?format=csv`); const text = await r.text();
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /^attachment; filename="posts-\d{8}\.csv"$/); assert.match(r.headers.get('content-type'), /^text\/csv/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('cache-control'), 'no-store');
    const lines = text.replace(/^﻿/, '').split('\r\n');
    assert.equal(lines[0], 'id,note,qty');
    assert.equal(lines[1], `${ROW},"'=HYPERLINK(""http://evil.example"",""x"")",-5`);   // formula neutralised, a real negative number left alone
    assert.equal(lines[2], `${ROW},'+1+1,'abc`.replace("'abc", 'abc'));                    // text in an integer column that is not a number: note neutralised, "abc" is plain text
    assert.equal(lines[3], `${ROW},'@SUM(A1),3`);
    assert.equal(lines[4], `${ROW},'\t=1,`);
    assert.equal(lines[5], `${ROW},'-2+3,7`);
    assert.equal(lines[6], `${ROW},"say ""hi"", ok",1`);
    assert.ok(text.includes('<img src=x onerror=alert(1)>')); // text stays text; it is not altered, and never rendered here
    assert.deepEqual(emitted.map(([n, p]) => [n, p.props.format, p.props.count]), [['data_export', 'csv', 8]]);
    assert.equal(calls[0][5], 20000);
});

test('csvCell and toCsv on their own', () => {
    for (const bad of ['=1', '+1', '-1+1', '@x', '\t1', '\r1', ' =1', '  @x']) assert.ok(csvCell(bad, 'text').replace(/^"/, '').startsWith("'") || csvCell(bad, 'text').startsWith('"\''), JSON.stringify(bad));
    assert.equal(csvCell(-5, 'number'), '-5'); assert.equal(csvCell('-1e3', 'number'), '-1e3'); assert.equal(csvCell('-5', 'text'), "'-5"); assert.equal(csvCell(true, 'boolean'), 'true'); assert.equal(csvCell(null, 'text'), ''); assert.equal(csvCell({ a: 1 }, 'json'), '"{""a"":1}"');
    assert.equal(toCsv([{ name: 'a', type: 'text' }], [{ a: 'x' }]), '﻿a\r\nx\r\n');
});

test('json export: parsed json columns, attachment, capped at the row limit with a truncation header', async () => {
    reset();
    behavior.page = (app, table, o) => ({ columns: [{ name: 'id', type: 'uuid' }, { name: 'meta', type: 'json' }], hasMore: true, rows: Array.from({ length: o.limit }, (_, i) => ({ id: ROW, meta: '{"n":' + (o.offset + i) + '}' })) });
    const r = await req('GET', `${PID}/data/posts/export?format=json`); const b = await r.json();
    assert.match(r.headers.get('content-disposition'), /\.json"$/); assert.equal(r.headers.get('x-export-truncated'), '1'); assert.equal(r.headers.get('x-export-rows'), String(EXPORT_MAX_ROWS));
    assert.equal(b.rows.length, EXPORT_MAX_ROWS); assert.deepEqual(b.rows[7].meta, { n: 7 });
    assert.equal((await req('GET', `${PID}/data/posts/export?format=xml`)).status, 400);
});

test('an export stops at the size cap, and keeps what it has when the proxy says a page is too large', async () => {
    reset();
    behavior.page = (app, table, o) => { if (o.offset >= 200) throw new ProxyAdminError(413, 'too_large'); return { columns: [{ name: 'id', type: 'uuid' }], hasMore: true, rows: Array.from({ length: o.limit }, () => ({ id: ROW })) }; };
    const r = await req('GET', `${PID}/data/posts/export?format=csv`); assert.equal(r.status, 200); assert.equal(r.headers.get('x-export-truncated'), '1'); assert.equal(r.headers.get('x-export-rows'), '200');
    reset(); behavior.page = (a, t, o) => ({ columns: [{ name: 'note', type: 'text' }], hasMore: true, rows: Array.from({ length: o.limit }, () => ({ note: 'x'.repeat(40000) })) });
    const big = await req('GET', `${PID}/data/posts/export?format=csv`); assert.equal(big.headers.get('x-export-truncated'), '1'); assert.ok(Number(big.headers.get('x-export-rows')) <= 50);
});

test('deleting a row: checked names, creator only, one measured event; a row that is not there is 404; an owner table is refused by the proxy', async () => {
    reset();
    assert.equal((await req('DELETE', `${PID}/data/posts/rows/${ROW}`, { token: 'tok-other' })).status, 403);
    assert.equal((await req('DELETE', `${PID}/data/posts/rows/not-a-uuid`)).status, 400);
    assert.equal((await req('DELETE', `${PID}/data/Posts/rows/${ROW}`)).status, 404);
    assert.deepEqual(calls, []);
    const r = await req('DELETE', `${PID}/data/posts/rows/${ROW}`); assert.deepEqual([r.status, await r.json()], [200, { deleted: 1 }]);
    assert.deepEqual(calls, [['deleteRow', 'my-app', 'posts', ROW]]);
    assert.deepEqual(emitted.map(([n, p]) => [n, p.props.count]), [['data_row_deleted', 1]]);
    behavior.del = () => { throw new ProxyAdminError(404, 'not_found'); }; assert.equal((await req('DELETE', `${PID}/data/posts/rows/${ROW}`)).status, 404);
    behavior.del = () => { throw new ProxyAdminError(403, 'not_viewable'); }; assert.equal((await req('DELETE', `${PID}/data/diary/rows/${ROW}`)).status, 403);
});

test('deleting a person goes through one of their rows and is a measured deletion', async () => {
    reset();
    const r = await req('DELETE', `${PID}/data/orders/people/${ROW}`); assert.deepEqual([r.status, await r.json()], [200, { rows: 4, files: 1 }]);
    assert.deepEqual(calls, [['deletePerson', 'my-app', 'orders', ROW]]); assert.deepEqual(emitted.map(([n, p]) => [n, p.props.count]), [['data_row_deleted', 4]]);
    assert.equal((await req('DELETE', `${PID}/data/orders/people/${ROW}`, { token: 'tok-other' })).status, 403);
});

test('the rate limit answers 429', async () => {
    reset(); const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await req('GET', `${PID}/data`, { base: 'limited' })).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
});
