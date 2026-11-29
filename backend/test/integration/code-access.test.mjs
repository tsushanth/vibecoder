// Code view, ZIP download and import, end to end through the real router. Nothing contacts a database, a worker or a model provider.
import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

const OWNER = 'owner-1', STRANGER = 'stranger-2';
const PRIV = '11111111-1111-4111-8111-111111111111';
const PUB = '22222222-2222-4222-8222-222222222222';
const NOREPO = '33333333-3333-4333-8333-333333333333';
const PAGE = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Cat Clicker</title></head><body><h1>Cats</h1><script src="app.js"></script></body></html>';
const { writeZip, readZip } = await import('../../lib/zipKit.js');
const { rawZip, SYMLINK } = await import('../helpers/zipRaw.mjs');
const mkBundle = (files) => writeZip(files.map(([path, data]) => ({ path, data: Buffer.from(data) }))).toString('base64');
const CURRENT = mkBundle([['index.html', PAGE], ['app.js', 'console.log("current")'], ['img/logo.png', '\x89PNG\r\n\x1a\n\0\0']]);
const OLD = mkBundle([['index.html', PAGE], ['app.js', 'console.log("old")']]);
const HOSTILE = rawZip([{ name: 'index.html', data: PAGE }, { name: '../../etc/evil.js', data: 'x' }, { name: 'a\\b.js', data: 'x' }, { name: 'l.js', data: '/etc/passwd', ...SYMLINK }, { name: 'app.js', data: '</script><script>alert(1)</script>' }]).toString('base64');

const rows = {
    [PRIV]: { id: PRIV, title: 'Cat Clicker!', creator_id: OWNER, is_public: false, github_repo: 'app-priv', bundle: null },
    [PUB]: { id: PUB, title: 'Public One', creator_id: OWNER, is_public: true, github_repo: null, bundle: CURRENT },
    [NOREPO]: { id: NOREPO, title: 'Local', creator_id: OWNER, is_public: false, github_repo: null, bundle: HOSTILE },
};
const inserts = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'users') { const id = eqOf(q, 'user_id'); return { data: id === 'device-1' ? { email: null } : { email: `${id}@example.com` }, error: null }; }
    if (q.table === 'projects' && q.op === 'insert') { inserts.push(q.payload); return { data: q.payload, error: null }; }
    if (q.table === 'projects' && q.single) { const r = rows[eqOf(q, 'id')]; return r ? { data: r, error: null } : { data: null, error: { code: 'PGRST116' } }; }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => {
    t = String(t);
    if (t.startsWith('tok-')) return { data: { user: { id: t.slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null };
    if (t.startsWith('down-')) throw new Error('network down');
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
};
const { default: router } = await import('../../routes/codeAccess.routes.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');

const realFetch = globalThis.fetch;
let srv, workerCalls, workerBundleStatus, workerVersions, initRepoOk;
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        workerCalls.push({ path: u.pathname, method: o.method || 'GET', body: o.body, secret: o.headers?.['x-worker-secret'] });
        if (u.hostname !== 'worker.test') throw new Error('unexpected outbound ' + u.hostname);
        const j = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
        let m;
        if ((m = /^\/bundle-at\/([^/]+)\/([^/]+)$/.exec(u.pathname))) return workerVersions[m[2]] ? j(200, { bundle: workerVersions[m[2]] }) : j(404, { code: 'commit_not_found' });
        if (/^\/bundle\//.test(u.pathname)) return j(workerBundleStatus, workerBundleStatus === 200 ? { bundle: CURRENT } : { error: 'x' });
        if (u.pathname === '/init-repo') return initRepoOk ? j(200, { repoName: 'app-new' }) : j(500, { error: 'x' });
        throw new Error('unexpected worker path ' + u.pathname);
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '50mb' })); app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { workerCalls = []; workerBundleStatus = 200; workerVersions = { abc1234: OLD }; initRepoOk = true; inserts.length = 0; _clearAuthCache(); delete process.env.CODE_VIEW_ENABLED; delete process.env.PROJECT_IMPORT_ENABLED; delete process.env.VIBEBUILD_KILL_SWITCH; });

let ipN = 0;
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
const get = (path, token, ip) => quiet(() => realFetch(`${srv.base}/api/projects${path}`, { headers: { 'X-Forwarded-For': ip || `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) } }));
const post = (path, body, token, ip) => quiet(() => realFetch(`${srv.base}/api/projects${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Forwarded-For': ip || `10.2.${Math.floor(++ipN / 250)}.${ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
const on = () => { process.env.CODE_VIEW_ENABLED = '1'; process.env.PROJECT_IMPORT_ENABLED = '1'; };

// ---------------- flags off: byte-identical ----------------
test('flags off: all three routes fall through exactly like a path that does not exist (same status and body as a bare app), nothing is contacted', async () => {
    const bare = express(); const bareSrv = await listen(bare);
    try {
        for (const [method, path, body] of [['GET', `/${PRIV}/code`], ['GET', `/${PRIV}/download`], ['POST', '/import', { creatorId: OWNER, html: PAGE }]]) {
            const mine = await quiet(() => realFetch(`${srv.base}/api/projects${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer tok-${OWNER}` }, body: body ? JSON.stringify(body) : undefined }));
            const ref = await realFetch(`${bareSrv.base}/api/projects${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
            assert.equal(mine.status, ref.status); assert.equal(await mine.text(), await ref.text());
            assert.equal(mine.headers.get('cache-control'), ref.headers.get('cache-control'));
        }
        assert.equal(workerCalls.length, 0); assert.equal(inserts.length, 0);
    } finally { await bareSrv.close(); }
});

test('flags off: the rate limiters are not consulted (twelve import calls from one address never turn into a 429)', async () => {
    for (let i = 0; i < 12; i++) assert.equal((await post('/import', { creatorId: OWNER, html: PAGE }, `tok-${OWNER}`, '9.9.9.9')).status, 404);
});

test('each flag switches only its own routes', async () => {
    process.env.CODE_VIEW_ENABLED = '1';
    assert.equal((await get(`/${PUB}/code`)).status, 200);
    assert.equal((await post('/import', { creatorId: OWNER, html: PAGE }, `tok-${OWNER}`)).status, 404);
    delete process.env.CODE_VIEW_ENABLED; process.env.PROJECT_IMPORT_ENABLED = '1';
    assert.equal((await get(`/${PUB}/code`)).status, 404);
    assert.equal((await post('/import', { creatorId: OWNER, html: PAGE }, `tok-${OWNER}`)).status, 200);
});

// ---------------- authorization on every read route ----------------
for (const route of ['code', 'download']) {
    test(`${route}: a private project needs the creator's token (none/invalid -> 401, a stranger -> 404, the creator -> 200)`, async () => {
        on();
        assert.equal((await get(`/${PRIV}/${route}`)).status, 401);
        assert.equal((await get(`/${PRIV}/${route}`, 'garbage')).status, 401);
        assert.equal((await get(`/${PRIV}/${route}`, `tok-${STRANGER}`)).status, 404);
        assert.equal(workerCalls.length, 0, 'nothing was fetched for a caller who may not read');
        assert.equal((await get(`/${PRIV}/${route}`, `tok-${OWNER}`)).status, 200);
    });
    test(`${route}: a body/query user id never counts as identity`, async () => {
        on();
        assert.equal((await get(`/${PRIV}/${route}?userId=${OWNER}&creatorId=${OWNER}`)).status, 401);
        assert.equal((await get(`/${PRIV}/${route}?userId=${OWNER}`, `tok-${STRANGER}`)).status, 404);
    });
    test(`${route}: a public (listed) project can be read by anyone, signed in or not`, async () => {
        on();
        assert.equal((await get(`/${PUB}/${route}`)).status, 200);
        assert.equal((await get(`/${PUB}/${route}`, `tok-${STRANGER}`)).status, 200);
    });
    test(`${route}: unknown / malformed ids are 404, a bad sha is 400, an unreachable sign-in service is 503 (not a 401)`, async () => {
        on();
        assert.equal((await get(`/00000000-0000-4000-8000-000000000000/${route}`, `tok-${OWNER}`)).status, 404);
        assert.equal((await get(`/not-a-uuid/${route}`, `tok-${OWNER}`)).status, 404);
        for (const sha of ['zzzzzzz', 'abc', '../../x', 'abc1234;rm', 'a'.repeat(41)]) assert.equal((await get(`/${PRIV}/${route}?sha=${encodeURIComponent(sha)}`, `tok-${OWNER}`)).status, 400, sha);
        const r = await get(`/${PRIV}/${route}`, `down-${OWNER}`); assert.equal(r.status, 503); assert.equal(r.headers.get('retry-after'), '5');
        assert.equal(workerCalls.length, 0);
    });
}

// ---------------- the code view ----------------
test('code: lists the current files with their text, language and size; index.html first; binaries are listed without content', async () => {
    on();
    const r = await get(`/${PRIV}/code`, `tok-${OWNER}`); const b = await r.json();
    assert.equal(r.headers.get('content-type').split(';')[0], 'application/json');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(b.files.map((f) => f.path), ['index.html', 'app.js', 'img/logo.png']);
    assert.equal(b.files[0].language, 'html'); assert.equal(b.files[0].content, PAGE); assert.equal(b.files[1].language, 'javascript');
    assert.equal(b.files[2].text, false); assert.equal(b.files[2].content, undefined);
    assert.equal(b.sha, null);
    assert.equal(workerCalls[0].path, '/bundle/app-priv'); assert.equal(workerCalls[0].secret, 'test-worker-secret');
});

test('code: a saved version is read through the worker by commit id only (case-folded), and an unknown one is a 404', async () => {
    on();
    const b = await (await get(`/${PRIV}/code?sha=ABC1234`, `tok-${OWNER}`)).json();
    assert.equal(b.sha, 'abc1234'); assert.equal(b.files.find((f) => f.path === 'app.js').content, 'console.log("old")');
    assert.equal(workerCalls[0].path, '/bundle-at/app-priv/abc1234');
    assert.equal((await get(`/${PRIV}/code?sha=deadbee`, `tok-${OWNER}`)).status, 404);
    assert.equal((await get(`/${PUB}/code?sha=abc1234`)).status, 404, 'a project with no history has no versions');
});

test('code: worker down -> falls back to the stored copy for the current version, 502 for an old version', async () => {
    on(); workerBundleStatus = 500;
    assert.equal((await get(`/${PRIV}/code`, `tok-${OWNER}`)).status, 404, 'no stored copy: nothing to show');
    assert.equal((await get(`/${PUB}/code`)).status, 200);
    workerVersions = {};
    const orig = globalThis.fetch;
    globalThis.fetch = (u, o) => (String(u).includes('/bundle-at/') ? Promise.reject(new Error('down')) : orig(u, o));
    try { assert.equal((await get(`/${PRIV}/code?sha=abc1234`, `tok-${OWNER}`)).status, 502); } finally { globalThis.fetch = orig; }
});

test('code: XSS / path hygiene: hostile paths from a stored bundle are dropped, file text is only ever JSON, never an HTML page', async () => {
    on();
    const r = await get(`/${NOREPO}/code`, `tok-${OWNER}`); const b = await r.json();
    assert.deepEqual(b.files.map((f) => f.path), ['index.html', 'app.js']);
    assert.match(r.headers.get('content-type'), /^application\/json/);
    assert.equal(b.files[1].content, '</script><script>alert(1)</script>');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('code: caps - a big text file is listed but not sent; the total sent is bounded', async () => {
    on();
    const big = 'x'.repeat(600 * 1024);
    rows[NOREPO].bundle = mkBundle([['index.html', PAGE], ['big.js', big], ['a.js', 'y'.repeat(400 * 1024)], ['b.js', 'y'.repeat(400 * 1024)], ['c.js', 'y'.repeat(400 * 1024)], ['d.js', 'y'.repeat(400 * 1024)], ['e.js', 'y'.repeat(400 * 1024)], ['f.js', 'y'.repeat(400 * 1024)], ['g.js', 'y'.repeat(400 * 1024)], ['h.js', 'y'.repeat(400 * 1024)]]);
    try {
        const b = await (await get(`/${NOREPO}/code`, `tok-${OWNER}`)).json();
        assert.equal(b.files.find((f) => f.path === 'big.js').tooLarge, true);
        assert.equal(b.files.find((f) => f.path === 'big.js').content, undefined);
        const sent = b.files.reduce((n, f) => n + (f.content ? f.content.length : 0), 0);
        assert.ok(sent <= 3 * 1024 * 1024, String(sent));
        assert.ok(b.omitted >= 2);
    } finally { rows[NOREPO].bundle = HOSTILE; }
});

// ---------------- the ZIP download ----------------
test('download: an attachment ZIP with nosniff, a safe name, and only clean files (re-packed)', async () => {
    on();
    const r = await get(`/${PRIV}/download`, `tok-${OWNER}`);
    assert.equal(r.headers.get('content-type'), 'application/zip');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="cat-clicker.zip"');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const files = readZip(Buffer.from(await r.arrayBuffer())).files;
    assert.deepEqual(files.map((f) => f.path).sort(), ['app.js', 'img/logo.png', 'index.html']);
    assert.equal(files.find((f) => f.path === 'app.js').data.toString(), 'console.log("current")');
});

test('download: a specific version has its own contents and the short commit id in the file name', async () => {
    on();
    const r = await get(`/${PRIV}/download?sha=abc1234`, `tok-${OWNER}`);
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="cat-clicker-abc1234.zip"');
    const files = readZip(Buffer.from(await r.arrayBuffer())).files;
    assert.equal(files.find((f) => f.path === 'app.js').data.toString(), 'console.log("old")');
});

test('download: a stored bundle with hostile entries yields a ZIP without them', async () => {
    on();
    const r = await get(`/${NOREPO}/download`, `tok-${OWNER}`);
    assert.deepEqual(readZip(Buffer.from(await r.arrayBuffer())).files.map((f) => f.path), ['index.html', 'app.js']);
});

test('download: limited per address', async () => {
    on();
    let last;
    for (let i = 0; i < 22; i++) last = await get(`/${PUB}/download`, undefined, '7.7.7.7');
    assert.equal(last.status, 429);
});

// ---------------- import ----------------
const tok = (id) => `tok-${id}`;
const zipB64 = (files) => rawZip(files.map(([name, data]) => ({ name, data }))).toString('base64');

test('import: needs the signed-in account itself (no token 401, another user 403, anonymous device id 401), before any work or booking', async () => {
    on();
    const body = { creatorId: OWNER, html: PAGE };
    assert.equal((await post('/import', body)).status, 401);
    assert.equal((await post('/import', body, 'garbage')).status, 401);
    assert.equal((await post('/import', body, tok(STRANGER))).status, 403);
    assert.equal((await post('/import', { creatorId: 'device-1', html: PAGE })).status, 401);
    assert.equal((await post('/import', { creatorId: 'device-1', html: PAGE }, tok('device-1'))).status, 200, 'a verified token for that id is the only way in');
    assert.equal(inserts.length, 1);
});

test('import: body validation (id required; exactly one of zip/html; zip must be base64 and at most 5 MB; html at most 1 MB)', async () => {
    on();
    assert.equal((await post('/import', { html: PAGE }, tok(OWNER))).status, 400);
    assert.equal((await post('/import', { creatorId: OWNER }, tok(OWNER))).status, 400);
    assert.equal((await post('/import', { creatorId: OWNER, html: PAGE, zip: zipB64([['index.html', PAGE]]) }, tok(OWNER))).status, 400);
    assert.equal((await post('/import', { creatorId: OWNER, zip: '***not base64***' }, tok(OWNER))).status, 400);
    assert.equal((await post('/import', { creatorId: OWNER, zip: 'A'.repeat(7_000_000) }, tok(OWNER))).status, 413);
    assert.equal((await post('/import', { creatorId: OWNER, html: '<p>' + 'x'.repeat(1024 * 1024) }, tok(OWNER))).status, 413);
    assert.equal((await post('/import', { creatorId: { $ne: 1 }, html: PAGE }, tok(OWNER))).status, 400);
    assert.equal(workerCalls.length, 0); assert.equal(inserts.length, 0);
});

test('import: a good ZIP creates an UNLISTED project owned by the caller, the worker gets only the cleaned bundle', async () => {
    on();
    const r = await post('/import', { creatorId: OWNER, creatorName: 'Sam\u0000 T', zip: zipB64([['site/index.html', PAGE], ['site/app.js', 'x=1'], ['site/run.sh', 'rm -rf /'], ['site/.env', 'K=1']]) }, tok(OWNER));
    const b = await r.json();
    assert.equal(r.status, 200, JSON.stringify(b));
    assert.equal(b.fileCount, 2); assert.ok(b.skipped.some((s) => s.path === 'run.sh'));
    assert.equal(inserts.length, 1);
    const row = inserts[0];
    assert.equal(row.creator_id, OWNER); assert.equal(row.is_public, false); assert.equal(row.github_repo, 'app-new'); assert.equal(row.title, 'Cat Clicker'); assert.equal(row.project_type, 'web_app');
    assert.ok(!row.creator_name.includes('\u0000'));
    const init = workerCalls.find((c) => c.path === '/init-repo');
    const sent = readZip(Buffer.from(JSON.parse(init.body).bundle, 'base64')).files.map((f) => f.path);
    assert.deepEqual(sent, ['index.html', 'app.js']);
});

test('import: a refused import (scan, framework, hostile zip) costs nothing: the worker is never called and no project row is written', async () => {
    on();
    const KEY = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
    const cases = [
        [{ html: `<html><body><script>const k="${KEY}"</script></body></html>` }, 422, 'scan_failed'],
        [{ zip: zipB64([['index.html', '<html><body><script type="module" src="/src/main.tsx"></script></body></html>']]) }, 422, 'framework_source'],
        [{ zip: rawZip([{ name: '../x.html', data: PAGE }]).toString('base64') }, 400, 'unsafe_path'],
        [{ zip: Buffer.from('this is not a zip file, honest').toString('base64') }, 400, 'invalid_zip'],
    ];
    for (const [extra, status, code] of cases) {
        const r = await post('/import', { creatorId: OWNER, ...extra }, tok(OWNER)); const b = await r.json();
        assert.equal(r.status, status, JSON.stringify(b)); assert.equal(b.code, code);
        assert.ok(!JSON.stringify(b).includes(KEY));
    }
    assert.equal(workerCalls.length, 0); assert.equal(inserts.length, 0);
});

test('import: no place to store the files (worker refuses) is a 502 and writes no project row', async () => {
    on(); initRepoOk = false;
    const r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER));
    assert.equal(r.status, 502); assert.equal(inserts.length, 0);
});

test('import: cost guard - the kill switch pauses imports like saves; per-address hourly cap of 10', async () => {
    on(); process.env.VIBEBUILD_KILL_SWITCH = 'on';
    const r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER)); assert.equal(r.status, 503); assert.equal((await r.json()).code, 'paused');
    assert.equal(workerCalls.length, 0); assert.equal(inserts.length, 0);
    process.env.VIBEBUILD_KILL_SWITCH = 'off';
    let last;
    for (let i = 0; i < 11; i++) last = await post('/import', { creatorId: `u${i}`, html: PAGE }, tok(`u${i}`), '8.8.8.8');
    assert.equal(last.status, 429);
});
