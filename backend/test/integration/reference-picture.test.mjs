import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
import { zip, file } from '../helpers/zip.mjs';
import { readZip } from '../../routes/github.routes.js';
const { supabase } = await import('../../config/database.js');

const PID = '01234567-89ab-cdef-0123-456789abcdef';
const BUNDLE = zip([file('index.html', '<html></html>'), file('reference.png', 'PICTURE')]);
let description = 'a todo app'; const inserted = []; const built = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: { email: 'x@example.com' }, error: null };
    if (q.table === 'projects' && q.op === 'insert') { inserted.push(q.payload); return { data: { id: 'f' }, error: null }; }
    if (q.table === 'projects' && q.single) return { data: { id: PID, title: 'T', description, creator_id: 'owner', bundle: BUNDLE, github_repo: null }, error: null };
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
const call = (path, { token, body } = {}) => realFetch(`${srv.base}/api/projects/${PID}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, json: await r.json() }));
const files = (b) => readZip(b).map((f) => f.path);

test('project read: the creator\'s own token gets the stored bundle, anyone else gets it without the picture', async () => {
    description = 'a todo app';
    assert.equal((await call('', { token: 'tok-owner' })).json.project.bundle, BUNDLE);
    for (const token of [undefined, 'tok-stranger', 'junk']) assert.deepEqual(files((await call('', { token })).json.project.bundle), ['index.html'], String(token));
});

test('project read: a remix holds someone else\'s picture, so its owner does not get it either', async () => {
    description = 'Forked from "Todo" by Ann. a todo app';
    assert.deepEqual(files((await call('', { token: 'tok-owner' })).json.project.bundle), ['index.html']);
});

test('remix and APK export leave the picture out', async () => {
    description = 'a todo app';
    assert.equal((await call('/fork', { token: 'tok-stranger', body: { userId: 'stranger' } })).status, 200);
    assert.deepEqual(files(inserted.at(-1).bundle), ['index.html']);
    assert.equal((await call('/export-apk', { token: 'tok-owner', body: { userId: 'owner' } })).status, 200);
    assert.deepEqual(files(built.at(-1)), ['index.html']);
    assert.equal((await call('/export-apk', { token: 'tok-owner', body: { userId: 'owner', bundle: BUNDLE } })).status, 200);
    assert.deepEqual(files(built.at(-1)), ['index.html']);
});
