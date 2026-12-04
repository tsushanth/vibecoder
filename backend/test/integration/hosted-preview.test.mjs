import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
import { zip, file } from '../helpers/zip.mjs';
import { needsHostedPreview, hostedPreviewUrl } from '../../lib/hostedPreview.js';
const { supabase } = await import('../../config/database.js');

const PID = '01234567-89ab-cdef-0123-456789abcdef';
const BUNDLE = zip([file('index.html', '<html></html>')]);
let row;
beforeEach(() => { row = { id: PID, title: 'T', description: 'a todo app', creator_id: 'owner', bundle: BUNDLE, github_repo: null, published_url: null, preview_url: 'https://preview-01234567-89a.vibebuild.cc' }; });
stubSupabase(supabase, (q) => (q.table === 'projects' && q.single ? { data: row, error: null } : { data: [], error: null }));
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token', status: 401 } });
const { default: router } = await import('../../routes/projects.routes.js');

let srv; const quietly = { log: console.log, warn: console.warn, error: console.error };
before(async () => {
    console.log = console.warn = console.error = () => {};
    const app = express(); app.use(express.json()); app.use('/api/projects', router); srv = await listen(app);
});
after(async () => { Object.assign(console, quietly); await srv.close(); });

const android = { 'x-platform': 'android', 'x-app-version': '2.7.6' };
const read = (headers = {}, token) => fetch(`${srv.base}/api/projects/${PID}`, { headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } }).then(async (r) => (await r.json()).project);

test('an installed Android release gets the address, never another person\'s files', async () => {
    for (const token of [undefined, 'tok-stranger', 'junk']) {
        const p = await read(android, token);
        assert.equal(p.bundle, null, String(token));
        assert.equal(p.published_url, 'https://preview-01234567-89a.vibebuild.cc');
        assert.equal(p.publishedUrl, null, 'the app is not reported as published');
    }
});

test('the published address comes before the preview one', async () => {
    row.published_url = 'https://todo.vibebuild.cc';
    assert.equal((await read(android)).published_url, 'https://todo.vibebuild.cc');
});

test('with no https address the release gets neither files nor an address', async () => {
    row.preview_url = 'http://178.0.0.1:8080/x';
    const p = await read(android, 'tok-stranger');
    assert.equal(p.bundle, null);
    assert.equal(p.published_url, null);
});

test('the creator, proved by their own token, still gets the files', async () => {
    const p = await read(android, 'tok-owner');
    assert.equal(p.bundle, BUNDLE);
    assert.ok(!('published_url' in p));
});

test('a remix holds someone else\'s code, so its owner on an installed release does not get the files either', async () => {
    row.description = 'Forked from "Todo" by Ann. a todo app';
    const p = await read(android, 'tok-owner');
    assert.equal(p.bundle, null);
    assert.equal(p.published_url, null, 'the app makes its owner a preview itself; a preview site is not shown as published');
    row.published_url = 'https://mine.vibebuild.cc';
    assert.equal((await read(android, 'tok-owner')).published_url, 'https://mine.vibebuild.cc');
    assert.equal((await read({ ...android, 'x-preview-isolated': '1' }, 'tok-owner')).bundle, BUNDLE);
});

test('a project with no creator is nobody\'s own', async () => {
    row.creator_id = null;
    assert.equal((await read(android)).bundle, null);
});

test('a release that isolates previews, the website and iOS are unchanged', async () => {
    for (const headers of [{ ...android, 'x-preview-isolated': '1' }, {}, { 'x-platform': 'ios' }, { 'x-platform': 'web' }]) {
        const p = await read(headers, 'tok-stranger');
        assert.equal(p.bundle, BUNDLE, JSON.stringify(headers));
        assert.ok(!('published_url' in p));
    }
});

test('the address helper takes https only', () => {
    assert.equal(hostedPreviewUrl(null, 'javascript:alert(1)', 'file:///etc/hosts', 'nonsense'), null);
    assert.equal(hostedPreviewUrl('http://a.example', 'https://b.example'), 'https://b.example');
    assert.equal(needsHostedPreview({ headers: {} }), false);
});

test('switch on: the creator on an installed release is given the preview address, so the app need not publish one', async (t) => {
    row.id = PID;
    row.preview_url = `https://prev-01234567.vibebuild.cc`;
    assert.ok(!('preview_url' in await read(android, 'tok-owner')), 'off by default');
    process.env.ANDROID_PREVIEW_ADDRESS_ENABLED = 'true';
    t.after(() => { delete process.env.ANDROID_PREVIEW_ADDRESS_ENABLED; });
    const mine = await read(android, 'tok-owner');
    assert.equal(mine.preview_url, row.preview_url); assert.equal(mine.bundle, BUNDLE); assert.ok(!('published_url' in mine));
    row.published_url = 'https://todo.vibebuild.cc';
    assert.equal((await read(android, 'tok-owner')).preview_url, 'https://todo.vibebuild.cc');
    row.published_url = null;
    for (const other of ['https://somebody.vibebuild.cc', 'http://prev-01234567.vibebuild.cc', null]) {
        row.preview_url = other;
        assert.ok(!('preview_url' in await read(android, 'tok-owner')), String(other));
    }
    row.preview_url = `https://prev-01234567.vibebuild.cc`;
    assert.ok(!('preview_url' in await read(android, 'tok-stranger')));
    assert.ok(!('preview_url' in await read({ ...android, 'x-preview-isolated': '1' }, 'tok-owner')));
    assert.ok(!('preview_url' in await read({}, 'tok-owner')));
});
