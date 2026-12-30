// Google Play export end to end through the real projects router, with a fake build worker. Nothing contacts a database or a worker.
import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');
const { zip, file } = await import('../helpers/zip.mjs');

const PID = '0f8e2b6c-1234-4abc-9def-001122334455';
const DEFAULT_PKG = 'com.vibebuild.app.a0f8e2b6c12344abc9def';
const BUNDLE = zip([file('index.html', '<!doctype html><title>Beans</title>')]);
const KEY = { jks: Buffer.from('fake keystore bytes for the test, not a real key').toString('base64'), password: 'creator-secret-pw-123', alias: 'upload' };
let events = [], updates = [], savedPackage = null, columnMissing = false, project;
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { if (q.op === 'insert') events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'projects' && q.op === 'update') {
        updates.push({ payload: q.payload, filters: q.filters });
        if (columnMissing) return { data: null, error: { code: '42703', message: 'column projects.android_package does not exist' } };
        if (!savedPackage) savedPackage = q.payload.android_package;
        return { data: null, error: null };
    }
    if (q.table === 'projects' && q.single) {
        const cols = q.filters.find((f) => f[0] === 'select')?.[1] || '';
        if (eqOf(q, 'id') !== PID) return { data: null, error: { code: 'PGRST116' } };
        if (cols === 'android_package') return columnMissing ? { data: null, error: { code: '42703' } } : { data: { android_package: savedPackage }, error: null };
        if (cols === 'bundle') return { data: { bundle: BUNDLE }, error: null };
        return { data: project, error: null };
    }
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad token' } });
const { default: projects } = await import('../../routes/projects.routes.js');
const { default: slides } = await import('../../routes/slides.routes.js');
const { appEvents } = await import('../../lib/appEventsInstance.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');
const { packageNameProblem, readKey, aabFileName } = await import('../../lib/aabExport.js');

const realFetch = globalThis.fetch;
let srv, workerCalls, workerReply;
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.hostname !== 'worker.test') throw new Error('unexpected outbound ' + u.hostname);
        const body = JSON.parse(o.body || '{}');
        workerCalls.push({ path: u.pathname, secret: o.headers?.['x-worker-secret'], body });
        return workerReply(body);
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '50mb' })); app.locals.proxyAdmin = { configured: false };
    app.use('/api/projects', slides); app.use('/api/projects', projects);
    app.use((req, res) => res.status(404).json({ fallthrough: true }));
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const logs = [];
const orig = { log: console.log, warn: console.warn, error: console.error };
beforeEach(() => {
    appEvents._resetForTests(); _clearAuthCache(); events = []; updates = []; workerCalls = []; savedPackage = null; columnMissing = false; logs.length = 0;
    project = { id: PID, title: 'Bean Counter!', creator_id: 'owner', github_repo: null, preview_url: 'https://preview-abc123def456.vibebuild.cc', published_url: null };
    process.env.AAB_EXPORT_ENABLED = 'true';
    workerReply = (body) => new Response(JSON.stringify({ success: true, kind: body.key ? 'update' : 'first', file: Buffer.from('PK zip').toString('base64'), fileSize: 6, aabSize: 5, packageName: body.packageName, versionCode: 94600000, targetSdk: 36, certificateSha256: 'AB:CD', buildTime: 40 }), { status: 200, headers: { 'content-type': 'application/json' } });
    for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.map(String).join(' '));
});
test.afterEach(() => { Object.assign(console, orig); delete process.env.AAB_EXPORT_ENABLED; });

let ip = 0;
const call = (method, body, token = 'tok-owner') => realFetch(`${srv.base}/api/projects/${PID}/export-aab`, {
    method, headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.7.${(++ip >> 8) & 255}.${ip & 255}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
}).then(async (r) => ({ status: r.status, json: await r.json(), headers: r.headers }));
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };
const played = () => events.filter((e) => e.event === 'play_export');

test('switch off: both routes step aside, /modes says aabExport false, the worker is never called', async () => {
    delete process.env.AAB_EXPORT_ENABLED;
    assert.deepEqual((await call('POST', { packageName: 'com.acme.beans' })).json, { fallthrough: true });
    assert.deepEqual((await call('GET')).json, { fallthrough: true });
    assert.equal(workerCalls.length, 0);
    const modes = await (await realFetch(`${srv.base}/api/projects/modes`)).json();
    assert.equal(modes.aabExport, false);
    process.env.AAB_EXPORT_ENABLED = 'true';
    assert.equal((await (await realFetch(`${srv.base}/api/projects/modes`)).json()).aabExport, true);
});

test('owner only, with a real sign-in: signed out 401, someone else 404, a mismatched body userId 403', async () => {
    assert.equal((await call('POST', { packageName: 'com.acme.beans' }, null)).status, 401);
    assert.equal((await call('POST', { packageName: 'com.acme.beans' }, 'tok-stranger')).status, 404);
    assert.equal((await call('POST', { packageName: 'com.acme.beans', userId: 'someone' })).status, 403);
    assert.equal((await call('GET', null, 'tok-stranger')).status, 404);
    assert.equal(workerCalls.length, 0);
});

test('first export: the creator\'s package goes to the worker with the stored bundle and host, is saved once, and the zip comes back', async () => {
    const r = await call('POST', { packageName: 'com.acme.beans', bundle: 'ignored' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.equal(r.json.kind, 'first');
    assert.equal(r.json.fileName, 'Bean-Counter-google-play.zip');
    assert.equal(r.json.packageName, 'com.acme.beans');
    assert.equal(workerCalls.length, 1);
    const w = workerCalls[0];
    assert.equal(w.path, '/build-aab');
    assert.equal(w.secret, 'test-worker-secret');
    assert.equal(w.body.packageName, 'com.acme.beans');
    assert.equal(w.body.host, 'preview-abc123def456.vibebuild.cc');
    assert.notEqual(w.body.bundle, 'ignored');
    assert.equal('key' in w.body, false);
    assert.deepEqual(updates.map((u) => u.payload), [{ android_package: 'com.acme.beans' }]);
    assert.ok(updates[0].filters.some((f) => f[0] === 'is' && f[1] === 'android_package' && f[2] === null), 'saved only while none is saved');
    await until(() => played().length);
    assert.deepEqual(played()[0].props.aab_kind, 'first');
    assert.deepEqual(played()[0].props.aab_result, 'ok');
});

test('the saved package wins: GET shows it locked, a different one is refused, an update without a package name uses it', async () => {
    savedPackage = 'com.acme.beans';
    assert.deepEqual((await call('GET')).json, { success: true, packageName: 'com.acme.beans', locked: true, defaultPackage: DEFAULT_PKG });
    const refused = await call('POST', { packageName: 'com.other.app' });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'package_locked');
    const r = await call('POST', { key: KEY });
    assert.equal(r.status, 200);
    assert.equal(r.json.kind, 'update');
    assert.equal(workerCalls.at(-1).body.packageName, 'com.acme.beans');
    assert.deepEqual(workerCalls.at(-1).body.key, KEY);
    assert.equal(updates.length, 0);
    await until(() => played().length >= 2);
    assert.deepEqual(played().map((e) => [e.props.aab_kind, e.props.aab_result]), [['first', 'package_locked'], ['update', 'ok']]);
});

test('nothing saved and no pick: the default package; GET shows it unlocked', async () => {
    assert.deepEqual((await call('GET')).json, { success: true, packageName: DEFAULT_PKG, locked: false, defaultPackage: DEFAULT_PKG });
    await call('POST', {});
    assert.equal(workerCalls[0].body.packageName, DEFAULT_PKG);
});

test('before the migration (no android_package column): exports still work and nothing breaks', async () => {
    columnMissing = true;
    assert.equal((await call('GET')).json.locked, false);
    const r = await call('POST', { packageName: 'com.acme.beans' });
    assert.equal(r.status, 200);
});

test('bad package names and malformed keys are refused before any build', async () => {
    for (const [pkg, code] of [['beans', 'package_format'], ['com.vibebuild.mine', 'package_reserved'], ['com.example.beans', 'package_example'], ['Com.Acme.Beans', 'package_format']]) {
        const r = await call('POST', { packageName: pkg });
        assert.equal(r.status, 400, pkg); assert.equal(r.json.code, code, pkg);
    }
    for (const key of ['string', { jks: 'short', password: 'abcdefgh' }, { ...KEY, password: '123' }, { ...KEY, alias: '\u0001' }, [1]]) {
        const r = await call('POST', { packageName: 'com.acme.beans', key });
        assert.equal(r.status, 400); assert.equal(r.json.code, 'key_invalid');
    }
    assert.equal(workerCalls.length, 0);
});

test('a key the worker cannot open is a clear 400 key_invalid; busy is 503; anything else 502 with a fixed message', async () => {
    workerReply = () => new Response(JSON.stringify({ error: 'The key or its password is not right.', code: 'key_invalid' }), { status: 400 });
    let r = await call('POST', { packageName: 'com.acme.beans', key: KEY });
    assert.equal(r.status, 400); assert.equal(r.json.code, 'key_invalid');
    assert.match(r.json.error, /upload key or its password is not right/);
    workerReply = () => new Response(JSON.stringify({ error: 'APK build queue full.', code: 'busy' }), { status: 429 });
    r = await call('POST', { packageName: 'com.acme.beans' });
    assert.equal(r.status, 503); assert.equal(r.json.code, 'busy');
    workerReply = () => new Response(JSON.stringify({ error: 'gradle said something', code: 'build_failed' }), { status: 500 });
    r = await call('POST', { packageName: 'com.acme.beans' });
    assert.equal(r.status, 502); assert.equal(r.json.code, 'build_failed');
    assert.doesNotMatch(JSON.stringify(r.json), /gradle said/);
    assert.equal(updates.length, 0, 'a failed export saves no package name');
    await until(() => played().length >= 3);
    assert.deepEqual(played().map((e) => e.props.aab_result), ['key_invalid', 'busy', 'failed']);
});

test('a project with no web address cannot be exported (the Capacitor shell needs its https origin)', async () => {
    project = { ...project, preview_url: null, published_url: null };
    const r = await call('POST', { packageName: 'com.acme.beans' });
    assert.equal(r.status, 409); assert.equal(r.json.code, 'no_host');
});

test('the key, its password and the package name never reach a log line or an event', async () => {
    await call('POST', { packageName: 'com.acme.beans', key: KEY });
    workerReply = () => new Response('{}', { status: 500 });
    await call('POST', { packageName: 'com.acme.beans', key: KEY });
    await until(() => played().length >= 2);
    const all = logs.join('\n') + JSON.stringify(events);
    for (const secret of [KEY.password, KEY.jks, 'com.acme.beans']) assert.ok(!all.includes(secret), `leaked ${secret.slice(0, 8)}`);
    for (const e of played()) assert.deepEqual(Object.keys(e.props).sort(), ['aab_kind', 'aab_result', 'duration_ms', 'source']);
});

test('helpers: package rules match the worker; key shape; file name', () => {
    assert.equal(packageNameProblem(DEFAULT_PKG, PID), null);
    assert.equal(packageNameProblem('com.vibebuild.app.aother', PID), 'package_reserved');
    assert.equal(packageNameProblem(`com.${'a'.repeat(96)}`, PID), null);
    assert.equal(packageNameProblem(`com.${'a'.repeat(97)}`, PID), 'package_format');
    assert.equal(packageNameProblem('com.new.app', PID), 'package_format');
    assert.equal(readKey({}), undefined);
    assert.deepEqual(readKey({ key: { ...KEY, alias: '' } }).key.alias, 'upload');
    assert.equal(aabFileName('Zażółć!'), 'Zazoc-google-play.zip');
    assert.equal(aabFileName(''), 'app-google-play.zip');
});
