// Slides exports end to end through the real router. Nothing contacts a database, a worker or a model provider.
import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');
const { writeZip, readZip, STORED_LIMITS } = await import('../../lib/zipKit.js');

const OWNER = 'owner-1', STRANGER = 'stranger-2';
const DECK_ID = '44444444-4444-4444-8444-444444444444';
const APP_ID = '55555555-5555-4555-8555-555555555555';
const deck = { title: 'Pitch', theme: 'paper', slides: [{ layout: 'title', title: 'Bean There' }, { layout: 'bullets', title: 'Why', bullets: ['Traffic'] }, { layout: 'closing', title: 'Thanks' }] };
const mk = (files) => writeZip(Object.entries(files).map(([p, d]) => ({ path: p, data: Buffer.from(d) }))).toString('base64');
const rows = {
    [DECK_ID]: { id: DECK_ID, title: 'Pitch', creator_id: OWNER, is_public: false, github_repo: null, bundle: mk({ 'deck.json': JSON.stringify(deck), 'index.html': '<!doctype html>' }), updated_at: 't1' },
    [APP_ID]: { id: APP_ID, title: 'App', creator_id: OWNER, is_public: false, github_repo: null, bundle: mk({ 'index.html': '<!doctype html>' }), updated_at: 't1' },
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
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
};
const { default: router } = await import('../../routes/slides.routes.js');
const { _resetUserWindow } = await import('../../routes/codeAccess.routes.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');

const realFetch = globalThis.fetch;
let srv, workerCalls, workerReply;
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.hostname !== 'worker.test') throw new Error('unexpected outbound ' + u.hostname);
        workerCalls.push({ path: u.pathname, secret: o.headers?.['x-worker-secret'], body: JSON.parse(o.body || '{}') });
        return workerReply();
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', router);
    app.use((req, res) => res.status(404).json({ fallthrough: true }));
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { workerCalls = []; emitted.length = 0; _resetUserWindow(); _clearAuthCache(); delete process.env.SLIDES_MODE_ENABLED; workerReply = () => new Response(Buffer.from('%PDF-1.7 fake'), { status: 200, headers: { 'content-type': 'application/pdf' } }); });

let ipN = 0;
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
const get = (p, token) => quiet(() => realFetch(`${srv.base}/api/projects${p}`, { headers: { 'X-Forwarded-For': `10.9.0.${++ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) } }));

test('switch off: every slides path falls through, nothing is read or contacted', async () => {
    for (const p of ['/slides', '/slides.pptx', '/slides.pdf']) {
        const r = await get(`/${DECK_ID}${p}`, `tok-${OWNER}`);
        assert.equal(r.status, 404);
        assert.deepEqual(await r.json(), { fallthrough: true });
    }
    assert.equal(workerCalls.length, 0);
});

test('info: tells a deck from an app; strangers and signed-out callers get nothing', async () => {
    process.env.SLIDES_MODE_ENABLED = 'true';
    assert.deepEqual(await (await get(`/${DECK_ID}/slides`, `tok-${OWNER}`)).json(), { success: true, isDeck: true, slides: 3, title: 'Pitch' });
    assert.deepEqual(await (await get(`/${APP_ID}/slides`, `tok-${OWNER}`)).json(), { success: true, isDeck: false });
    assert.equal((await get(`/${DECK_ID}/slides`, `tok-${STRANGER}`)).status, 404);
    assert.equal((await get(`/${DECK_ID}/slides`)).status, 401);
});

test('pptx: the owner gets an editable PowerPoint; others and non-decks do not', async () => {
    process.env.SLIDES_MODE_ENABLED = 'true';
    const r = await get(`/${DECK_ID}/slides.pptx`, `tok-${OWNER}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="pitch.pptx"');
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    const files = readZip(Buffer.from(await r.arrayBuffer()), { limits: STORED_LIMITS, onUnsafePath: 'skip' }).files;
    assert.equal(files.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.path)).length, 3);
    assert.ok(emitted.some((e) => e.event === 'slides_exported' && e.props.format === 'pptx' && e.props.count === 3));
    assert.equal((await get(`/${DECK_ID}/slides.pptx`, `tok-${STRANGER}`)).status, 404);
    assert.equal((await get(`/${DECK_ID}/slides.pptx`)).status, 401);
    const notDeck = await get(`/${APP_ID}/slides.pptx`, `tok-${OWNER}`);
    assert.equal(notDeck.status, 404);
    assert.equal((await notDeck.json()).code, 'not_a_deck');
    assert.equal(workerCalls.length, 0);
});

test('pdf: printed by the worker from the normalised deck; worker trouble is a clear error', async () => {
    process.env.SLIDES_MODE_ENABLED = 'true';
    const r = await get(`/${DECK_ID}/slides.pdf`, `tok-${OWNER}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(await r.arrayBuffer()).toString(), '%PDF-1.7 fake');
    assert.equal(workerCalls[0].path, '/slides/pdf');
    assert.ok(workerCalls[0].secret);
    assert.equal(workerCalls[0].body.deck.slides.length, 3);
    assert.equal(workerCalls[0].body.deck.version, 1);
    workerReply = () => new Response('{"error":"busy"}', { status: 429, headers: { 'content-type': 'application/json' } });
    const busy = await get(`/${DECK_ID}/slides.pdf`, `tok-${OWNER}`);
    assert.equal(busy.status, 503);
    assert.equal(busy.headers.get('retry-after'), '10');
    workerReply = () => new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
    assert.equal((await (await get(`/${DECK_ID}/slides.pdf`, `tok-${OWNER}`)).json()).code, 'pdf_failed');
    assert.equal((await get(`/${DECK_ID}/slides.pdf`, `tok-${STRANGER}`)).status, 404);
});

test('modes: always answers which optional modes are on, with no sign-in', async (t) => {
    t.after(() => { delete process.env.SOURCE_DOC_ENABLED; });
    assert.deepEqual(await (await get('/modes')).json(), { slides: false, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: false });
    process.env.SLIDES_MODE_ENABLED = 'true';
    assert.deepEqual(await (await get('/modes')).json(), { slides: true, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: false });
    process.env.SOURCE_DOC_ENABLED = 'true';
    const r = await get('/modes');
    assert.deepEqual(await r.json(), { slides: true, sourceDoc: true, quickEdit: false, dataDash: false, aabExport: false });
    assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
});
