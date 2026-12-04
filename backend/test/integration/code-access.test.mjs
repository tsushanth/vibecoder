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

const PRIV2 = '55555555-5555-4555-8555-555555555555', PRIV3 = '66666666-6666-4666-8666-666666666666', LISTED = '77777777-7777-4777-8777-777777777777';
const WITH_PLATFORM = rawZip([['index.html', PAGE], ['app.js', 'x=1'], ['vibe.manifest.json', '{"secret":"name"}'], ['vibe.schema.json', '{}'], ['vibe.jobs.json', '[]'], ['data/vibe.jobs.json', '[]'], ['odd[1].js', 'y=2']].map(([name, data]) => ({ name, data }))).toString('base64');
const EXTRAS = '88888888-8888-4888-8888-888888888888';
const APP_FILES = ['index.html', 'app.js', '.well-known/site.txt'];
const NOT_APP_FILES = ['.git/config', '.env', 'src/.env.local', '.GitHub/x.yml', 'keys/id_rsa', 'cert.pem', 'credentials.json'];
const WITH_EXTRAS = rawZip([...APP_FILES, ...NOT_APP_FILES].map((name) => ({ name, data: name === 'index.html' ? PAGE : 'placeholder' }))).toString('base64');
const rows = {
    [EXTRAS]: { id: EXTRAS, title: 'Extras', creator_id: OWNER, is_public: true, github_repo: null, bundle: WITH_EXTRAS, updated_at: 't1' },
    [PRIV]: { id: PRIV, title: 'Cat Clicker!', creator_id: OWNER, is_public: false, github_repo: 'app-priv', bundle: null, updated_at: 't1' },
    [PRIV2]: { id: PRIV2, title: 'Two', creator_id: OWNER, is_public: false, github_repo: 'app-priv2', bundle: null, updated_at: 't1' },
    [PRIV3]: { id: PRIV3, title: 'Three', creator_id: OWNER, is_public: false, github_repo: 'app-priv3', bundle: null, updated_at: 't1' },
    [PUB]: { id: PUB, title: 'Public One', creator_id: OWNER, is_public: true, github_repo: null, bundle: CURRENT, updated_at: 't1' },
    [LISTED]: { id: LISTED, title: 'Listed Platform', creator_id: OWNER, is_public: true, github_repo: null, bundle: WITH_PLATFORM, updated_at: 't1' },
    [NOREPO]: { id: NOREPO, title: 'Local', creator_id: OWNER, is_public: false, github_repo: null, bundle: HOSTILE, updated_at: 't1' },
};
const selects = [];
const inserts = [];
let insertFails = false;
stubSupabase(supabase, (q) => {
    if (q.table === 'users') { const id = eqOf(q, 'user_id'); return { data: id === 'device-1' ? { email: null } : { email: `${id}@example.com` }, error: null }; }
    if (q.table === 'projects' && q.op === 'insert') { inserts.push(q.payload); return insertFails ? { data: null, error: { code: 'XX000', message: 'db down' } } : { data: q.payload, error: null }; }
    if (q.table === 'projects' && q.single) { selects.push(q.filters.find((f) => f[0] === 'select')?.[1] || ''); const r = rows[eqOf(q, 'id')]; return r ? { data: r, error: null } : { data: null, error: { code: 'PGRST116' } }; }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => {
    t = String(t);
    if (t.startsWith('tok-')) return { data: { user: { id: t.slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null };
    if (t.startsWith('down-')) throw new Error('network down');
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
};
const { default: router, MAX_READS_AT_ONCE, _readsNow, _resetUserWindow } = await import('../../routes/codeAccess.routes.js');
const { bundleCache, versionCache } = await import('../../lib/bundleCache.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');

const realFetch = globalThis.fetch;
let deleteRepoOk = true;
let srv, workerCalls, workerBundleStatus, workerVersions, initRepoOk, workerGate;
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        workerCalls.push({ path: u.pathname, method: o.method || 'GET', body: o.body, secret: o.headers?.['x-worker-secret'] });
        if (u.hostname !== 'worker.test') throw new Error('unexpected outbound ' + u.hostname);
        const j = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
        let m;
        if ((m = /^\/bundle-at\/([^/]+)\/([^/]+)$/.exec(u.pathname))) return workerVersions[m[2]] ? j(200, { bundle: workerVersions[m[2]] }) : j(404, { code: 'commit_not_found' });
        if (/^\/bundle\//.test(u.pathname)) { const reply = () => j(workerBundleStatus, workerBundleStatus === 200 ? { bundle: CURRENT } : workerBundleStatus === 503 ? { error: 'Busy', code: 'busy' } : { error: 'x' }); return workerGate ? workerGate.then(reply) : reply(); }
        if (o.method === 'DELETE' && /^\/repo\/[^/]+$/.test(u.pathname)) return j(deleteRepoOk ? 200 : 502, { success: deleteRepoOk });
        if (u.pathname === '/init-repo') return initRepoOk ? j(200, { repoName: 'app-new' }) : j(500, { error: 'x' });
        throw new Error('unexpected worker path ' + u.pathname);
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '50mb' })); app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { workerCalls = []; workerBundleStatus = 200; workerVersions = { abc1234: OLD }; initRepoOk = true; workerGate = null; insertFails = false; deleteRepoOk = true; inserts.length = 0; selects.length = 0; bundleCache.clear(); versionCache.clear(); _resetUserWindow(); _clearAuthCache(); delete process.env.CODE_VIEW_ENABLED; delete process.env.PROJECT_IMPORT_ENABLED; delete process.env.VIBEBUILD_KILL_SWITCH; });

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
test('code and download carry only app files, for the creator and for everyone else', async () => {
    on();
    for (const token of [undefined, `tok-${OWNER}`]) {
        const code = await (await get(`/${EXTRAS}/code`, token)).json();
        assert.deepEqual(code.files.map((f) => f.path).sort(), [...APP_FILES].sort(), String(token));
        for (const name of NOT_APP_FILES) assert.equal(JSON.stringify(code).includes(name), false, name);
        const zip = Buffer.from(await (await get(`/${EXTRAS}/download`, token)).arrayBuffer());
        assert.deepEqual(readZip(zip).files.map((f) => f.path).sort(), [...APP_FILES].sort(), String(token));
    }
});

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
    rows[PRIV].github_repo = null; try { assert.equal((await get(`/${PRIV}/code?sha=abc1234`, `tok-${OWNER}`)).status, 404, 'a project with no history has no versions'); } finally { rows[PRIV].github_repo = 'app-priv'; }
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

// ---------------- cost: caches, one fetch per key, caps, limits ----------------
test('the current files are fetched from the worker once inside the cache time, not once per request', async () => {
    on();
    for (let i = 0; i < 4; i++) assert.equal((await get(`/${PRIV}/code`, `tok-${OWNER}`)).status, 200);
    assert.equal((await get(`/${PRIV}/download`, `tok-${OWNER}`)).status, 200);
    assert.equal(workerCalls.filter((c) => c.path.startsWith('/bundle/')).length, 1);
    rows[PRIV].updated_at = 't2';
    try { await (await get(`/${PRIV}/code`, `tok-${OWNER}`)).json(); } finally { rows[PRIV].updated_at = 't1'; }
    assert.equal(workerCalls.filter((c) => c.path.startsWith('/bundle/')).length, 2, 'a changed updated_at is a different key');
});

test('a saved version is fetched once per (repo, commit); the same commit is shared by code and download', async () => {
    on();
    for (let i = 0; i < 3; i++) assert.equal((await get(`/${PRIV}/code?sha=abc1234`, `tok-${OWNER}`)).status, 200);
    assert.equal((await get(`/${PRIV}/download?sha=abc1234`, `tok-${OWNER}`)).status, 200);
    assert.equal(workerCalls.filter((c) => c.path.startsWith('/bundle-at/')).length, 1);
    workerVersions.def5678 = OLD;
    await (await get(`/${PRIV}/code?sha=def5678`, `tok-${OWNER}`)).json();
    assert.equal(workerCalls.filter((c) => c.path.startsWith('/bundle-at/')).length, 2);
});

test('requests that arrive while a fetch is running share it (one worker call for three readers)', async () => {
    on();
    let release; workerGate = new Promise((r) => { release = r; });
    const calls = [get(`/${PRIV}/code`, `tok-${OWNER}`), get(`/${PRIV}/code`, `tok-${OWNER}`)];
    await new Promise((r) => setTimeout(r, 50));
    release();
    const rs = await Promise.all(calls);
    assert.deepEqual(rs.map((r) => r.status), [200, 200]);
    assert.equal(workerCalls.filter((c) => c.path.startsWith('/bundle/')).length, 1);
});

test('at most two reads run at once in the process; the next is told to come back, and the slot is given back afterwards', async () => {
    on();
    assert.equal(MAX_READS_AT_ONCE, 2);
    let release; workerGate = new Promise((r) => { release = r; });
    const held = [get(`/${PRIV}/code`, `tok-${OWNER}`), get(`/${PRIV2}/code`, `tok-${OWNER}`)];
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(_readsNow(), 2);
    const third = await get(`/${PRIV3}/code`, `tok-${OWNER}`);
    assert.equal(third.status, 503); assert.equal((await third.json()).code, 'busy'); assert.equal(third.headers.get('retry-after'), '5');
    release(); await Promise.all(held);
    assert.equal(_readsNow(), 0);
    workerGate = null;
    assert.equal((await get(`/${PRIV3}/code`, `tok-${OWNER}`)).status, 200);
});

test('a person is limited to 30 reads a minute whatever address they use; an address is limited too', async () => {
    on();
    let last;
    for (let i = 0; i < 31; i++) last = await get(`/${PUB}/code`, `tok-${OWNER}`, `10.50.${Math.floor(i / 250)}.${i % 250}`);
    assert.equal(last.status, 429); assert.equal((await last.json()).code, 'rate_limited');
    _clearAuthCache();
    let ip; for (let i = 0; i < 32; i++) ip = await get(`/${PUB}/code`, undefined, '10.60.0.1');
    assert.equal(ip.status, 429);
});

// ---------------- what is shown to whom ----------------
test('earlier versions are for the creator only: a listed project answers 403 owner_only to anyone else, before any worker call', async () => {
    on();
    for (const token of [undefined, `tok-${STRANGER}`]) for (const route of ['code', 'download']) {
        const r = await get(`/${PUB}/${route}?sha=abc1234`, token); assert.equal(r.status, 403, route); assert.equal((await r.json()).code, 'owner_only');
    }
    assert.equal((await get(`/${PUB}/code?sha=abc1234`, `tok-${OWNER}`)).status, 404, 'the creator gets through to the (missing) history');
    assert.equal(workerCalls.length, 0);
});

test('platform files (vibe.manifest.json, vibe.schema.json, vibe.jobs.json) are hidden from everyone but the creator, in the view and in the ZIP', async () => {
    on();
    for (const token of [undefined, `tok-${STRANGER}`]) {
        const b = await (await get(`/${LISTED}/code`, token)).json();
        assert.deepEqual(b.files.map((f) => f.path), ['index.html', 'app.js']);
        const files = readZip(Buffer.from(await (await get(`/${LISTED}/download`, token)).arrayBuffer())).files.map((f) => f.path).sort();
        assert.deepEqual(files, ['app.js', 'index.html']);
        assert.ok(!JSON.stringify(b).includes('secret'));
    }
    const own = await (await get(`/${LISTED}/code`, `tok-${OWNER}`)).json();
    assert.deepEqual(own.files.map((f) => f.path).sort(), ['app.js', 'data/vibe.jobs.json', 'index.html', 'vibe.jobs.json', 'vibe.manifest.json', 'vibe.schema.json'].sort());
});

test('files the view and the ZIP cannot carry are reported, not dropped silently', async () => {
    on();
    const b = await (await get(`/${LISTED}/code`, `tok-${OWNER}`)).json();
    assert.equal(b.skippedCount, 1); assert.deepEqual(b.skipped, [{ path: 'odd[1].js', reason: 'unsafe_path' }]);
    const d = await get(`/${LISTED}/download`, `tok-${OWNER}`);
    assert.equal(d.headers.get('x-omitted-files'), '1'); assert.match(d.headers.get('access-control-expose-headers'), /X-Omitted-Files/);
    await d.arrayBuffer();
    const clean = await get(`/${PUB}/download`); assert.equal(clean.headers.get('x-omitted-files'), '0'); await clean.arrayBuffer();
});

test('the stored bundle is not read before the access decision (a stranger on a private project never causes a bundle read)', async () => {
    on();
    selects.length = 0;
    assert.equal((await get(`/${PRIV}/code`, `tok-${STRANGER}`)).status, 404);
    assert.equal((await get(`/${PRIV}/code`)).status, 401);
    assert.ok(selects.length === 2 && selects.every((c) => !/bundle/.test(c)), JSON.stringify(selects));
});

// ---------------- each flag gates its own routes (all three) ----------------
test('with only the import flag on, /code and /download are 404 (neither is gated by the wrong flag)', async () => {
    process.env.PROJECT_IMPORT_ENABLED = '1';
    for (const route of ['code', 'download']) { const r = await get(`/${PUB}/${route}`); assert.equal(r.status, 404, route); await r.text(); }
    assert.equal(workerCalls.length, 0);
    delete process.env.PROJECT_IMPORT_ENABLED; process.env.CODE_VIEW_ENABLED = '1';
    for (const route of ['code', 'download']) { const r = await get(`/${PUB}/${route}`); assert.equal(r.status, 200, route); await r.arrayBuffer(); }
    assert.equal((await post('/import', { creatorId: OWNER, html: PAGE }, `tok-${OWNER}`)).status, 404);
});

test('import: a ZIP with a file and a folder of the same name is refused before the worker is called', async () => {
    on();
    const r = await post('/import', { creatorId: OWNER, zip: zipB64([['index.html', PAGE], ['a.html', 'x'], ['a.html/b.css', 'a{}']]) }, tok(OWNER));
    assert.equal(r.status, 400); assert.equal((await r.json()).code, 'path_conflict');
    assert.equal(workerCalls.length, 0); assert.equal(inserts.length, 0);
});

// ---------------- review round 2 ----------------
const { costGuard } = await import('../../lib/costGuard.js');
/** Counts how many bookings the route took and how many it gave back or kept (attached to a project). */
function spyBookings() {
    const orig = costGuard.book; const st = { booked: 0, released: 0, attached: 0 };
    costGuard.book = async (...a) => {
        const r = await orig.apply(costGuard, a); if (!r?.ok) return r; st.booked += 1;
        return { ...r, release: async (...x) => { st.released += 1; return r.release?.(...x); }, attach: (...x) => { st.attached += 1; return r.attach?.(...x); } };
    };
    st.stop = () => { costGuard.book = orig; };
    return st;
}

test('import: a refused import gives its cost booking back (and a good one keeps it, attached to the new project)', async () => {
    on(); const spy = spyBookings();
    try {
        const KEY = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
        let r = await post('/import', { creatorId: OWNER, html: `<html><body><script>const k="${KEY}"</script></body></html>` }, tok(OWNER)); await r.text();
        assert.equal(r.status, 422); assert.deepEqual([spy.booked, spy.released], [1, 1], 'scan refusal');
        r = await post('/import', { creatorId: OWNER, zip: Buffer.from('not a zip at all').toString('base64') }, tok(OWNER)); await r.text();
        assert.equal(r.status, 400); assert.deepEqual([spy.booked, spy.released], [2, 2], 'invalid zip');
        initRepoOk = false;
        r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER)); await r.text();
        assert.equal(r.status, 502); assert.deepEqual([spy.booked, spy.released], [3, 3], 'no place to keep the files');
        initRepoOk = true;
        r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER)); await r.text();
        assert.equal(r.status, 200); assert.deepEqual([spy.booked, spy.released, spy.attached], [4, 3, 1], 'a good import keeps its booking');
    } finally { spy.stop(); }
});

test('import: when the project row cannot be saved, the repo the worker just created is deleted and the booking is given back', async () => {
    on(); insertFails = true; const spy = spyBookings();
    try {
        const r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER)); const b = await r.json();
        assert.equal(r.status, 500); assert.equal(b.code, 'server_error');
        const del = workerCalls.filter((c) => c.method === 'DELETE');
        assert.deepEqual(del.map((c) => c.path), ['/repo/app-new']); assert.equal(del[0].secret, 'test-worker-secret');
        assert.deepEqual([spy.booked, spy.released, spy.attached], [1, 1, 0]);
    } finally { spy.stop(); }
});

test('import: a failed cleanup call does not change the answer (still a 500 with the booking given back)', async () => {
    on(); insertFails = true; deleteRepoOk = false; const spy = spyBookings();
    try {
        const r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER)); await r.text();
        assert.equal(r.status, 500); assert.equal(spy.released, 1);
    } finally { spy.stop(); }
});

test('import: a good import deletes nothing', async () => {
    on();
    const r = await post('/import', { creatorId: OWNER, html: PAGE }, tok(OWNER)); await r.text();
    assert.equal(r.status, 200); assert.equal(workerCalls.filter((c) => c.method === 'DELETE').length, 0);
});

test('code: the worker answering busy (503) for the current files is a 503 busy, not "no files"; 429 too; other failures still use the stored copy', async () => {
    on();
    for (const status of [503, 429]) {
        workerBundleStatus = status; bundleCache.clear();
        const r = await get(`/${PRIV}/code`, `tok-${OWNER}`); const b = await r.json();
        assert.equal(r.status, 503, String(status)); assert.equal(b.code, 'busy');
    }
    workerBundleStatus = 500; bundleCache.clear();
    assert.equal((await get(`/${PUB}/code`)).status, 200, 'stored copy still used for other failures');
});
