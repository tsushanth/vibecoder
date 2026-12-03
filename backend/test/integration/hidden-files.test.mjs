import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
import { zip, file } from '../helpers/zip.mjs';
import { readZip } from '../../routes/github.routes.js';
import { withoutHiddenFiles, isHiddenName } from '../../lib/hiddenFiles.js';
const { supabase } = await import('../../config/database.js');

const PID = '01234567-89ab-cdef-0123-456789abcdef';
const BUNDLE = zip([file('.git/config', 'REMOTE'), file('index.html', '<html></html>'), file('.GIT/HEAD', 'ref'), file('.env', 'A=1'), file('a/.git/x', 'x'), file('app.js', '1'), file('.well-known/a.json', '{}')]);
const CLEAN = ['index.html', 'app.js', '.well-known/a.json'];
const inserted = []; const built = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: { email: 'x@example.com' }, error: null };
    if (q.table === 'projects' && q.op === 'insert') { inserted.push(q.payload); return { data: { id: 'f' }, error: null }; }
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'T', description: 'd', creator_id: 'owner', bundle: BUNDLE, github_repo: null }, error: null };
    return q.single ? { data: null, error: { code: 'PGRST116' } } : { data: [], error: null, count: 0 };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token', status: 401 } });
const { default: router } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let srv; const quietly = { log: console.log, warn: console.warn, error: console.error };
before(async () => {
    globalThis.fetch = (url, o = {}) => { const u = new URL(String(url)); if (u.hostname === '127.0.0.1') return realFetch(url, o); if (u.pathname === '/build-apk') built.push(JSON.parse(o.body).bundle); return Promise.resolve(new Response('{"success":true,"apk":"QQ=="}', { status: 200, headers: { 'content-type': 'application/json' } })); };
    console.log = console.warn = console.error = () => {};
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false }; app.use('/api/projects', router); srv = await listen(app);
});
after(async () => { Object.assign(console, quietly); globalThis.fetch = realFetch; await srv.close(); });
const call = (path, { token, body, method, headers = {} } = {}) => realFetch(`${srv.base}/api/projects/${PID}${path}`, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, json: await r.json() }));
const files = (b) => readZip(b).map((f) => f.path);

test('nobody reads them: not a stranger, not the creator, not an Android release', async () => {
    for (const opts of [{}, { token: 'tok-owner' }, { token: 'tok-owner', headers: { 'x-platform': 'android' } }, { token: 'tok-owner', headers: { 'x-platform': 'android', 'x-preview-isolated': '1' } }]) {
        const { bundle } = (await call('', opts)).json.project;
        assert.deepEqual(files(bundle), CLEAN, JSON.stringify(opts));
        assert.ok(!Buffer.from(bundle, 'base64').includes('REMOTE'));
    }
});

test('a remix, an APK export (also with the client\'s own copy) and a rename leave them out', async () => {
    assert.equal((await call('/fork', { token: 'tok-stranger', body: { userId: 'stranger' } })).status, 200);
    assert.deepEqual(files(inserted.at(-1).bundle), CLEAN);
    for (const body of [{ userId: 'owner' }, { userId: 'owner', bundle: BUNDLE }]) {
        assert.equal((await call('/export-apk', { token: 'tok-owner', body })).status, 200);
        assert.deepEqual(files(built.at(-1)), CLEAN);
    }
    const renamed = await call('', { token: 'tok-owner', method: 'PATCH', body: { userId: 'owner', title: 'New' } });
    if (renamed.json.project?.bundle) assert.deepEqual(files(renamed.json.project.bundle), CLEAN);
});

test('a clean bundle is handed on unchanged, and an unreadable one that names such a file is not handed out', () => {
    const clean = zip([file('index.html', 'x')]);
    assert.equal(withoutHiddenFiles(clean), clean);
    assert.equal(withoutHiddenFiles(null), null);
    assert.equal(withoutHiddenFiles(Buffer.from('not a zip .git/config').toString('base64')), null);
    const text = Buffer.from('<html>plain</html>').toString('base64');
    assert.equal(withoutHiddenFiles(text), text);
    assert.equal(isHiddenName('A\\.Git\\config'), true);
    assert.equal(isHiddenName('./index.html'), false);
});
