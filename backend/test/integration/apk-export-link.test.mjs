import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// Android export as a download link: the stored bundle only, a private short-lived copy, links only when switched on, events by name.
const PID = '01234567-89ab-cdef-0123-456789abcdef';
let events = []; let storedBundle = 'U1RPUkVE'; let storedStatus = 'ready'; const rpcs = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { if (q.op === 'insert') events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'Zażółć My App!', creator_id: 'owner', bundle: storedBundle, github_repo: null, preview_url: 'https://preview-abc123def456.vibebuild.cc', published_url: null, status: storedStatus }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: projects } = await import('../../routes/projects.routes.js');
const { default: eventsRouter } = await import('../../routes/events.routes.js');
const { appEvents } = await import('../../lib/appEventsInstance.js');
const { EXPORT_BUCKET, EXPORT_PREFIX, sweepExports, exportFileName, storeApk } = await import('../../lib/apkExport.js');
const { readDownloadToken, MARKER } = await import('../../lib/apkUsage.js');
const { zip, file } = await import('../helpers/zip.mjs');

const APK_B64 = Buffer.from('PK-fake-apk').toString('base64');
const realFetch = globalThis.fetch; let srv, forwarded, workerReply, store;
const fakeStorage = () => {
    const objects = new Map(); const log = { signed: [], removed: [] };
    return { objects, log, from: (bucket) => ({
        upload: async (path, buf, o) => { assert.equal(bucket, EXPORT_BUCKET); objects.set(path, { buf, o, created_at: new Date().toISOString() }); return { error: null }; },
        createSignedUrl: async (path, secs, o) => { log.signed.push({ path, secs, o }); return { data: { signedUrl: `https://store.test/sign/${path}?token=t` }, error: null }; },
        list: async () => ({ data: [...objects].map(([p, v]) => ({ name: p.slice(EXPORT_PREFIX.length + 1), created_at: v.created_at })), error: null }),
        remove: async (paths) => { log.removed.push(...paths); for (const p of paths) objects.delete(p); return { error: null }; },
    }) };
};
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/build-apk') { forwarded = JSON.parse(opts.body); return Promise.resolve(workerReply()); }
        return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.locals.storage = { from: (b) => store.from(b) };
    app.use('/api/projects', projects); app.use('/api/events', eventsRouter);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => {
    appEvents._resetForTests(); events = []; forwarded = null; store = fakeStorage();
    workerReply = () => new Response(JSON.stringify({ success: true, apk: APK_B64, apkSize: 11 }), { status: 200, headers: { 'content-type': 'application/json' } });
    delete process.env.APK_EXPORT_LINK; delete process.env.APK_SHELL_CAPACITOR;
    console.log = console.warn = console.error = () => {};
});
test.afterEach(() => { Object.assign(console, { log, warn, error }); });
let ip = 0;
const exportApk = (body = {}, headers = {}) => realFetch(`${srv.base}/api/projects/${PID}/export-apk`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner', 'x-forwarded-for': `10.9.${(++ip >> 8) & 255}.${ip & 255}`, ...headers }, body: JSON.stringify({ userId: 'owner', ...body }) }).then(async (r) => ({ status: r.status, json: await r.json() }));
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };
const names = () => events.map((e) => e.event).filter((e) => e.startsWith('export_'));

test('the client\'s own bundle is never built, in either delivery form', async () => {
    await exportApk({ bundle: 'RVZJTA==' });
    assert.equal(forwarded.bundle, 'U1RPUkVE');
    process.env.APK_EXPORT_LINK = 'true';
    await exportApk({ bundle: 'RVZJTA==', delivery: 'link' });
    assert.equal(forwarded.bundle, 'U1RPUkVE');
});

test('without the switch, a client that asks for a link still gets the file inline and nothing is stored', async () => {
    const r = await exportApk({ delivery: 'link' });
    assert.equal(r.status, 200); assert.equal(r.json.apk, APK_B64); assert.equal('downloadUrl' in r.json, false);
    assert.equal(store.objects.size, 0);
});

test('with the switch, a client that asks for a link gets a private, short-lived one and no file', async () => {
    process.env.APK_EXPORT_LINK = 'true';
    const r = await exportApk({ delivery: 'link' });
    assert.equal(r.status, 200); assert.equal(r.json.success, true);
    assert.equal('apk' in r.json, false);
    // the link handed out is this API's counted download address; it names the stored copy and the file name, signed
    const m = /^https:\/\/vibecoder-api\.fly\.dev\/api\/apk\/download\/([A-Za-z0-9_.-]+)$/.exec(r.json.downloadUrl);
    assert.ok(m, r.json.downloadUrl);
    const t = readDownloadToken(process.env.INTERNAL_SECRET, m[1]);
    assert.equal(t.projectId, PID); assert.match(t.path, /^_apk-exports\/[0-9a-f]{36}\.apk$/); assert.equal(t.fileName, 'Za_My_App.apk');
    assert.ok(store.objects.has(t.path));
    assert.equal(r.json.fileName, 'Za_My_App.apk');
    assert.ok(Date.parse(r.json.expiresAt) > Date.now() && Date.parse(r.json.expiresAt) <= Date.now() + 601_000);
    assert.equal(store.log.signed[0].secs, 600); assert.equal(store.log.signed[0].o.download, 'Za_My_App.apk');
    const [obj] = [...store.objects.values()];
    assert.equal(obj.buf.toString(), 'PK-fake-apk'); assert.equal(obj.o.contentType, 'application/vnd.android.package-archive'); assert.equal(obj.o.upsert, false);
});

test('a client that does not ask for a link (web, old Android) gets the file inline even with the switch on', async () => {
    process.env.APK_EXPORT_LINK = 'true';
    const r = await exportApk({});
    assert.equal(r.json.apk, APK_B64); assert.equal(store.objects.size, 0);
});

test('someone else\'s project is refused before anything is built or stored', async () => {
    process.env.APK_EXPORT_LINK = 'true';
    const r = await exportApk({ userId: 'intruder', delivery: 'link' }, { authorization: 'Bearer tok-intruder' });
    assert.equal(r.status, 403); assert.equal(forwarded, null); assert.equal(store.objects.size, 0); assert.deepEqual(names(), []);
});

test('events: started then ready, or started then failed, names and codes only', async () => {
    await exportApk({});
    await until(() => names().length >= 2);
    assert.deepEqual(names(), ['export_started', 'export_ready']);
    assert.deepEqual(Object.keys(events.find((e) => e.event === 'export_ready').props).sort(), ['duration_ms', 'internal', 'source']); // internal: growth context of the signed-in person (lib/growth.js)
    events = []; appEvents._resetForTests();
    workerReply = () => new Response(JSON.stringify({ error: 'gradle said something with /private/path and a@b.com' }), { status: 500 });
    const f = await exportApk({});
    assert.equal(f.status, 500);
    await until(() => names().length >= 2);
    assert.deepEqual(names(), ['export_started', 'export_failed']);
    const failed = events.find((e) => e.event === 'export_failed');
    assert.equal(failed.props.error_code, 'WORKER_HTTP'); assert.equal(failed.props.status, 500);
    assert.doesNotMatch(JSON.stringify(failed), /gradle|private|a@b/);
});

test('a failed store gives an error, not a link, and records the failure', async () => {
    process.env.APK_EXPORT_LINK = 'true';
    store.from = () => ({ upload: async () => ({ error: { message: 'nope' } }), list: async () => ({ data: [], error: null }) });
    const r = await exportApk({ delivery: 'link' });
    assert.equal(r.status, 500); assert.equal('downloadUrl' in r.json, false);
    await until(() => names().includes('export_failed'));
    assert.equal(events.find((e) => e.event === 'export_failed').props.error_code, 'SAVE_FAILED');
});

test('the newer shell is asked for only with its switch on and a web address; the legacy shell otherwise', async () => {
    await exportApk({}); assert.equal('shell' in forwarded, false);
    process.env.APK_SHELL_CAPACITOR = 'true';
    await exportApk({}); assert.equal(forwarded.shell, 'capacitor'); assert.equal(forwarded.host, 'preview-abc123def456.vibebuild.cc');
});

test('opened: signed-in only, records the name and client, nothing else', async () => {
    const post = (h) => realFetch(`${srv.base}/api/events/export-opened`, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ url: 'https://secret' }) });
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ authorization: 'Bearer tok-owner', 'x-client-platform': 'android' })).status, 200);
    await until(() => names().length >= 1);
    assert.deepEqual(events.at(-1), { user_id: 'owner', anon_id: null, event: 'export_opened', props: { internal: false, source: 'android' } });
});

test('sweep removes only stored exports past their life; names are random; file names are plain', async () => {
    const s = fakeStorage();
    s.objects.set(`${EXPORT_PREFIX}/old.apk`, { created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    s.objects.set(`${EXPORT_PREFIX}/new.apk`, { created_at: new Date().toISOString() });
    assert.equal(await sweepExports(s), 1);
    assert.deepEqual(s.log.removed, [`${EXPORT_PREFIX}/old.apk`]);
    assert.equal(await sweepExports({ from: () => { throw new Error('x'); } }), 0); // never throws
    assert.equal(exportFileName('../../etc/passwd'), 'etcpasswd.apk'); assert.equal(exportFileName('日本語'), 'app.apk');
    const a = await storeApk(s, Buffer.from('x')), b = await storeApk(s, Buffer.from('x'));
    assert.notEqual(a.path, b.path);
    assert.deepEqual(await storeApk(s, Buffer.alloc(0)), { error: 'SAVE_FAILED' });
});

test('the exported app carries the anonymous open ping in its index.html; APK_OPEN_PING=off leaves the bundle alone', async () => {
    storedBundle = zip([file('index.html', '<html><body><p>app</p></body></html>'), file('app.js', 'x()')]);
    try {
        await exportApk({});
        const html = Buffer.from(forwarded.bundle, 'base64').toString('latin1');
        assert.notEqual(forwarded.bundle, storedBundle);
        assert.ok(html.includes('app.js'));
        const { readZip } = await import('../../lib/zipKit.js');
        const index = readZip(Buffer.from(forwarded.bundle, 'base64')).files.find((f) => f.path === 'index.html');
        assert.ok(index.data.toString('utf8').includes(MARKER));
        assert.ok(index.data.toString('utf8').includes(`p=${PID}&i=`));
        process.env.APK_OPEN_PING = 'off';
        await exportApk({});
        assert.equal(forwarded.bundle, storedBundle);
    } finally { storedBundle = 'U1RPUkVE'; delete process.env.APK_OPEN_PING; }
});

test('an inline APK counts one download for the project', async () => {
    rpcs.length = 0;
    const orig = supabase.rpc;
    supabase.rpc = async (name, args) => { rpcs.push([name, args]); return { data: true, error: null }; };
    try {
        const r = await exportApk({});
        assert.equal(r.json.apk, APK_B64);
        await until(() => rpcs.length > 0);
        assert.deepEqual(rpcs, [['vibebuild_record_apk_download', { p_project: PID }]]);
    } finally { supabase.rpc = orig; }
});

// Same cause as the preview (29 Dec, 1 Jan): an app opened while still building has no code. Not "try previewing first": 409 not_ready.
test('export of an app still being built: 409 not_ready with a plain sentence, nothing sent to the worker', async () => {
    const keep = storedBundle; storedBundle = null; storedStatus = 'building';
    try {
        const r = await exportApk();
        assert.equal(r.status, 409);
        assert.equal(r.json.code, 'not_ready');
        assert.match(r.json.error, /still being built/);
        assert.equal(forwarded, null);
    } finally { storedBundle = keep; storedStatus = 'ready'; }
});
