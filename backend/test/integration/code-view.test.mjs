// Code view and ZIP download, end to end through the real router. Nothing contacts a database, a worker or a model provider.
import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1'; // let the recorder write to the stubbed client
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
import { rawZip, SYMLINK } from '../helpers/zipRaw.mjs';
const { supabase } = await import('../../config/database.js');

const OWNER = 'owner-1', STRANGER = 'stranger-2';
const PRIV = '11111111-1111-4111-8111-111111111111';
const PUB = '22222222-2222-4222-8222-222222222222';
const NOREPO = '33333333-3333-4333-8333-333333333333';
const EXTRAS = '88888888-8888-4888-8888-888888888888';
const LISTED = '77777777-7777-4777-8777-777777777777';
const PAGE = '<!doctype html><html><head><title>Cat Clicker</title></head><body><h1>Cats</h1><script src="app.js"></script></body></html>';
const { writeZip, readZip } = await import('../../lib/zipKit.js');
const mk = (files) => rawZip(files.map(([name, data]) => ({ name, data }))).toString('base64');
const mkClean = (files) => writeZip(files.map(([path, data]) => ({ path, data: Buffer.from(data) }))).toString('base64');
const CURRENT = mkClean([['index.html', PAGE], ['app.js', 'console.log("current")'], ['img/logo.png', '\x89PNG\r\n\x1a\n\0\0']]);
const HOSTILE = rawZip([{ name: 'index.html', data: PAGE }, { name: '../../etc/evil.js', data: 'x' }, { name: 'a\\b.js', data: 'x' }, { name: 'l.js', data: '/etc/passwd', ...SYMLINK }, { name: 'app.js', data: '</script><script>alert(1)</script>' }]).toString('base64');
const APP_FILES = ['index.html', 'app.js', '.well-known/site.txt'];
const NOT_APP_FILES = ['.git/config', '.env', 'src/.env.local', '.GitHub/x.yml', 'keys/id_rsa', 'cert.pem', 'credentials.json', 'a/.git/HEAD', 'serviceAccount-prod.json'];
const WITH_EXTRAS = mk([...APP_FILES, ...NOT_APP_FILES].map((name) => [name, name === 'index.html' ? PAGE : 'placeholder']));
const WITH_PLATFORM = mk([['index.html', PAGE], ['app.js', 'x=1'], ['vibe.manifest.json', '{"a":1}'], ['vibe.schema.json', '{}'], ['vibe.jobs.json', '[]'], ['data/vibe.jobs.json', '[]']]);
// Unreadable as a zip, yet it names a repository file: nothing may be handed out.
const GARBAGE_WITH_GIT = Buffer.from('not a zip at all .git/config token=abc').toString('base64');
const rows = {
    [PRIV]: { id: PRIV, title: 'Cat Clicker!', creator_id: OWNER, is_public: false, github_repo: 'app-priv', bundle: null, updated_at: 't1' },
    [PUB]: { id: PUB, title: 'Public One', creator_id: OWNER, is_public: true, github_repo: null, bundle: CURRENT, updated_at: 't1' },
    [NOREPO]: { id: NOREPO, title: 'Local', creator_id: OWNER, is_public: false, github_repo: null, bundle: HOSTILE, updated_at: 't1' },
    [EXTRAS]: { id: EXTRAS, title: 'Extras', creator_id: OWNER, is_public: true, github_repo: null, bundle: WITH_EXTRAS, updated_at: 't1' },
    [LISTED]: { id: LISTED, title: 'Listed Platform', creator_id: OWNER, is_public: true, github_repo: null, bundle: WITH_PLATFORM, updated_at: 't1' },
};
const emitted = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { emitted.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'projects' && q.single) { const r = rows[eqOf(q, 'id')]; return r ? { data: r, error: null } : { data: null, error: { code: 'PGRST116' } }; }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => {
    t = String(t);
    if (t.startsWith('tok-')) return { data: { user: { id: t.slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null };
    if (t.startsWith('down-')) throw new Error('network down');
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
};
const { default: router, MAX_READS_AT_ONCE, _readsNow, _resetUserWindow } = await import('../../routes/codeAccess.routes.js');
const { bundleCache } = await import('../../lib/bundleCache.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');

const realFetch = globalThis.fetch;
let srv, workerCalls, workerBundleStatus, workerGate;
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        workerCalls.push({ path: u.pathname, secret: o.headers?.['x-worker-secret'] });
        if (u.hostname !== 'worker.test') throw new Error('unexpected outbound ' + u.hostname);
        const j = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
        if (/^\/bundle\//.test(u.pathname)) { const reply = () => j(workerBundleStatus, workerBundleStatus === 200 ? { bundle: CURRENT } : workerBundleStatus === 503 ? { error: 'Busy', code: 'busy' } : { error: 'x' }); return workerGate ? workerGate.then(reply) : reply(); }
        throw new Error('unexpected worker path ' + u.pathname);
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { workerCalls = []; workerBundleStatus = 200; workerGate = null; emitted.length = 0; bundleCache.clear(); _resetUserWindow(); _clearAuthCache(); delete process.env.CODE_VIEW_ENABLED; delete process.env.CODE_VIEW_PUBLIC; rows[NOREPO].bundle = HOSTILE; rows[PUB].bundle = CURRENT; });

let ipN = 0;
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
const get = (path, token, ip) => quiet(() => realFetch(`${srv.base}/api/projects${path}`, { headers: { 'X-Forwarded-For': ip || `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) } }));
const on = () => { process.env.CODE_VIEW_ENABLED = '1'; };
const onPublic = () => { process.env.CODE_VIEW_ENABLED = '1'; process.env.CODE_VIEW_PUBLIC = '1'; };

test('flag off: both routes fall through exactly like a path that does not exist, nothing is contacted', async () => {
    const bare = express(); const bareSrv = await listen(bare);
    try {
        for (const path of [`/${PRIV}/code`, `/${PRIV}/download`]) {
            const mine = await get(path, `tok-${OWNER}`);
            const ref = await realFetch(`${bareSrv.base}/api/projects${path}`);
            assert.equal(mine.status, ref.status); assert.equal(await mine.text(), await ref.text());
        }
        assert.equal(workerCalls.length, 0);
        assert.equal(emitted.length, 0);
    } finally { await bareSrv.close(); }
});

test('the public switch alone does nothing: the main switch gates everything', async () => {
    process.env.CODE_VIEW_PUBLIC = '1';
    assert.equal((await get(`/${PUB}/code`, `tok-${OWNER}`)).status, 404);
});

for (const route of ['code', 'download']) {
    test(`${route}: a private project needs the creator's token (none/invalid 401, a stranger 404, the creator 200)`, async () => {
        on();
        assert.equal((await get(`/${PRIV}/${route}`)).status, 401);
        assert.equal((await get(`/${PRIV}/${route}`, 'garbage')).status, 401);
        assert.equal((await get(`/${PRIV}/${route}`, `tok-${STRANGER}`)).status, 404);
        assert.equal(workerCalls.length, 0, 'nothing was fetched for a caller who may not read');
        assert.equal((await get(`/${PRIV}/${route}`, `tok-${OWNER}`)).status, 200);
    });
    test(`${route}: a listed project is the creator's only while the public switch is off`, async () => {
        on();
        assert.equal((await get(`/${PUB}/${route}`)).status, 401);
        assert.equal((await get(`/${PUB}/${route}`, `tok-${STRANGER}`)).status, 404);
        assert.equal((await get(`/${PUB}/${route}`, `tok-${OWNER}`)).status, 200);
    });
    test(`${route}: with the public switch on, anyone can read a listed project but not a private one`, async () => {
        onPublic();
        assert.equal((await get(`/${PUB}/${route}`)).status, 200);
        assert.equal((await get(`/${PUB}/${route}`, `tok-${STRANGER}`)).status, 200);
        assert.equal((await get(`/${PRIV}/${route}`)).status, 401);
        assert.equal((await get(`/${PRIV}/${route}`, `tok-${STRANGER}`)).status, 404);
    });
    test(`${route}: an id in the query or body never counts as identity; unknown ids 404; unreachable sign-in is 503`, async () => {
        on();
        assert.equal((await get(`/${PRIV}/${route}?userId=${OWNER}&creatorId=${OWNER}`)).status, 401);
        assert.equal((await get(`/${PRIV}/${route}?userId=${OWNER}`, `tok-${STRANGER}`)).status, 404);
        assert.equal((await get(`/00000000-0000-4000-8000-000000000000/${route}`, `tok-${OWNER}`)).status, 404);
        assert.equal((await get(`/not-a-uuid/${route}`, `tok-${OWNER}`)).status, 404);
        const r = await get(`/${PRIV}/${route}`, `down-${OWNER}`); assert.equal(r.status, 503); assert.equal(r.headers.get('retry-after'), '5');
    });
    test(`${route}: repository, environment and key files are in neither answer, for the creator and for everyone else`, async () => {
        onPublic();
        for (const token of [undefined, `tok-${OWNER}`]) {
            const r = await get(`/${EXTRAS}/${route}`, token);
            if (route === 'code') {
                const body = await r.json();
                assert.deepEqual(body.files.map((f) => f.path).sort(), [...APP_FILES].sort(), String(token));
                for (const name of NOT_APP_FILES) assert.equal(JSON.stringify(body).includes(name), false, name);
            } else {
                const files = readZip(Buffer.from(await r.arrayBuffer())).files;
                assert.deepEqual(files.map((f) => f.path).sort(), [...APP_FILES].sort(), String(token));
            }
        }
    });
    test(`${route}: a bundle that cannot be read as a zip but names a repository file hands out nothing`, async () => {
        on(); rows[NOREPO].bundle = GARBAGE_WITH_GIT;
        const r = await get(`/${NOREPO}/${route}`, `tok-${OWNER}`);
        assert.equal(r.status, 422);
        assert.equal((await r.text()).includes('abc'), false);
    });
}

test('platform files are shown to the creator only', async () => {
    onPublic();
    const owner = await (await get(`/${LISTED}/code`, `tok-${OWNER}`)).json();
    assert.ok(owner.files.some((f) => f.path === 'vibe.manifest.json'));
    for (const token of [undefined, `tok-${STRANGER}`]) {
        const b = await (await get(`/${LISTED}/code`, token)).json();
        assert.deepEqual(b.files.map((f) => f.path).sort(), ['app.js', 'index.html']);
        const z = readZip(Buffer.from(await (await get(`/${LISTED}/download`, token)).arrayBuffer())).files.map((f) => f.path).sort();
        assert.deepEqual(z, ['app.js', 'index.html']);
    }
});

test('code: lists the files with text, language and size; index.html first; binaries listed without content; JSON only', async () => {
    on();
    const r = await get(`/${PRIV}/code`, `tok-${OWNER}`); const b = await r.json();
    assert.match(r.headers.get('content-type'), /^application\/json/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(b.files.map((f) => f.path), ['index.html', 'app.js', 'img/logo.png']);
    assert.equal(b.files[0].language, 'html'); assert.equal(b.files[0].content, PAGE);
    assert.equal(b.files[2].text, false); assert.equal(b.files[2].content, undefined);
    assert.equal(workerCalls[0].path, '/bundle/app-priv'); assert.equal(workerCalls[0].secret, 'test-worker-secret');
});

test('code: the creator cannot ask for an earlier version here (no such parameter is read)', async () => {
    on();
    const b = await (await get(`/${PRIV}/code?sha=abc1234`, `tok-${OWNER}`)).json();
    assert.equal(b.files.find((f) => f.path === 'app.js').content, 'console.log("current")');
});

test('code: worker down falls back to the stored copy, and is a 404 when there is none', async () => {
    on(); workerBundleStatus = 500;
    assert.equal((await get(`/${PRIV}/code`, `tok-${OWNER}`)).status, 404);
    assert.equal((await get(`/${NOREPO}/code`, `tok-${OWNER}`)).status, 200);
});

test('code: hostile stored entries are dropped and file text is only ever JSON', async () => {
    on();
    const r = await get(`/${NOREPO}/code`, `tok-${OWNER}`); const b = await r.json();
    assert.deepEqual(b.files.map((f) => f.path), ['index.html', 'app.js']);
    assert.equal(b.files[1].content, '</script><script>alert(1)</script>');
});

test('code: a big text file is listed but not sent; the total sent is bounded', async () => {
    on();
    rows[NOREPO].bundle = mkClean([['index.html', PAGE], ['big.js', 'x'.repeat(600 * 1024)], ...'abcdefgh'.split('').map((c) => [`${c}.js`, 'y'.repeat(400 * 1024)])]);
    const b = await (await get(`/${NOREPO}/code`, `tok-${OWNER}`)).json();
    assert.equal(b.files.find((f) => f.path === 'big.js').tooLarge, true);
    assert.equal(b.files.find((f) => f.path === 'big.js').content, undefined);
    assert.ok(b.files.reduce((n, f) => n + (f.content ? f.content.length : 0), 0) <= 3 * 1024 * 1024);
});

test('download: an attachment ZIP with nosniff, a safe name, and only clean files (re-packed)', async () => {
    on();
    const r = await get(`/${PRIV}/download`, `tok-${OWNER}`);
    assert.equal(r.headers.get('content-type'), 'application/zip');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="cat-clicker.zip"');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const files = readZip(Buffer.from(await r.arrayBuffer())).files;
    assert.deepEqual(files.map((f) => f.path).sort(), ['app.js', 'img/logo.png', 'index.html']);
    const h = await get(`/${NOREPO}/download`, `tok-${OWNER}`);
    assert.deepEqual(readZip(Buffer.from(await h.arrayBuffer())).files.map((f) => f.path), ['index.html', 'app.js']);
    assert.equal(h.headers.get('x-omitted-files'), '3');
});

test('download: limited per address', async () => {
    onPublic();
    let last;
    for (let i = 0; i < 22; i++) last = await get(`/${PUB}/download`, undefined, '7.7.7.7');
    assert.equal(last.status, 429);
});

test('reads in flight are capped; the rest are told to retry', async () => {
    on();
    let release; workerGate = new Promise((r) => { release = r; });
    const held = [];
    for (let i = 0; i < MAX_READS_AT_ONCE; i++) { rows[`p${i}`] = { ...rows[PRIV], id: `4444444${i}-4444-4444-8444-444444444444`, github_repo: `app-p${i}` }; rows[rows[`p${i}`].id] = rows[`p${i}`]; held.push(get(`/${rows[`p${i}`].id}/code`, `tok-${OWNER}`)); }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(_readsNow(), MAX_READS_AT_ONCE);
    const busy = await get(`/${PRIV}/code`, `tok-${OWNER}`);
    assert.equal(busy.status, 503); assert.equal(busy.headers.get('retry-after'), '5');
    release();
    for (const r of await Promise.all(held)) assert.equal(r.status, 200);
    assert.equal(_readsNow(), 0);
});

test('measured: a view and a download each emit one event with no content', async () => {
    on();
    await get(`/${PRIV}/code`, `tok-${OWNER}`); await get(`/${PRIV}/download`, `tok-${OWNER}`);
    await new Promise((r) => setTimeout(r, 100));
    const names = emitted.map((e) => e.event).sort();
    assert.deepEqual(names, ['code_viewed', 'zip_downloaded']);
    for (const e of emitted) assert.deepEqual(Object.keys(e.props).sort(), ['internal', 'source']); // internal: growth context (lib/growth.js)
});
