import './../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
process.env.APP_EVENTS_TEST = '1';
process.env.COST_UNPROVED_GENERATE_PER_HOUR = '500'; process.env.COST_GUARD_MODE = 'off'; // many builds from one test address; the windows are covered in cost-guard.test.mjs
const { supabase } = await import('../../config/database.js');
const { _deps } = await import('../../lib/buildFailure.js');

// "Behave like a collaborator" end to end through the API, with a fake database and a fake build worker: no network, no model.
let rows = new Map(); let events = []; let noColumn = false;
const MISSING = { code: '42703', message: 'column projects.build_question does not exist' };
const valueOf = (row, col) => (col.startsWith('build_question->>') ? row.build_question?.[col.slice('build_question->>'.length)] : row[col]);
const matches = (row, filters) => filters.every(([op, col, val]) => {
    if (op === 'eq') return valueOf(row, col) === val;
    if (op === 'is') return (valueOf(row, col) ?? null) === val;
    if (op === 'lt') return String(valueOf(row, col)) < String(val);
    if (op === 'gte') return String(valueOf(row, col)) >= String(val);
    if (op === 'or') return col === 'status.is.null,status.neq.question' && row.status !== 'question';
    return true;
});
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') {
        if (q.op === 'insert') events.push(q.payload);
        return { data: [], error: null, count: 0 };
    }
    if (q.table !== 'projects') return { data: null, error: null, count: 0 };
    const usesColumn = (q.payload && 'build_question' in q.payload) || q.filters.some((f) => String(f[1]).includes('build_question'));
    if (noColumn && usesColumn) return { data: null, error: MISSING };
    if (q.op === 'insert') { rows.set(q.payload.id, { created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...q.payload }); return { data: { id: q.payload.id }, error: null }; }
    const hit = [...rows.values()].filter((r) => matches(r, q.filters));
    if (q.op === 'update') { hit.forEach((r) => Object.assign(r, structuredClone(q.payload))); return { data: hit.map((r) => ({ id: r.id })), error: null }; }
    if (q.single) return hit[0] ? { data: structuredClone(hit[0]), error: null } : { data: null, error: q.maybe ? null : { code: 'PGRST116' } };
    return { data: structuredClone(hit), error: null, count: hit.length };
});
const { default: projects } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let worker; let sent = []; let srv;
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1' && u.port !== '1') return realFetch(url, o);
        if (u.hostname === 'worker.test' && u.pathname === '/generate') { const body = JSON.parse(o.body); sent.push(body); return worker(body); }
        return new Response('{}', { status: 200 });
    };
    _deps.report = () => {};
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', projects); srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { rows = new Map(); events = []; sent = []; noColumn = false; worker = () => new Response('{}', { status: 202 }); process.env.ASK_THEN_BUILD_ENABLED = 'true'; delete process.env.BUILD_NOTES_ENABLED; });

const quiet = async (fn) => { const { error, log, warn } = console; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { Object.assign(console, { error, log, warn }); } };
const post = (p, body, headers = {}) => quiet(() => realFetch(`${srv.base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
const get = async (p) => (await quiet(() => realFetch(`${srv.base}${p}`))).json();
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn(), 'timed out'); };
const settle = () => new Promise((r) => setTimeout(r, 60));
let users = 0; const newUser = () => `ask-user-${++users}-abcdef`;
const REQUEST = 'an app that turns on the lights in my house';
const QUESTION = { question: 'I cannot reach devices in your house. What would help?', options: [{ label: 'Checklist', result: 'A list you tick by hand; it controls nothing.' }, { label: 'Pretend panel', result: 'A practice panel with made-up lights.' }] };
const ANDROID_NEW = { headers: { 'x-platform': 'android' }, caps: { capabilities: ['ask'] } };
const ANDROID_OLD = { headers: { 'x-platform': 'android' }, caps: {} };

async function generate(userId, { headers, caps } = ANDROID_NEW, prompt = REQUEST, extra = {}) {
    const n = sent.length;
    const r = await post('/api/projects/generate', { prompt, userId, ...caps, ...extra }, headers);
    const text = await r.text();
    const lines = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    if (r.status === 200) await until(() => sent.length > n);
    return { status: r.status, lines, projectId: lines.find((e) => e.type === 'queued')?.projectId, body: sent.at(-1) };
}
const done = (body, extra) => post(new URL(body.callbackUrl).pathname, { status: 'ready', bundle: 'UEs', userId: body.userId, secret: body.callbackSecret, ...extra });
const NOTES = { changed: 'A booking form saved on this device. http://x.test', unchecked: 'Not tried yet: press Save.', next: 'Tell me your phone number.' };
const CAPABLE = { headers: { 'x-platform': 'android' }, caps: { capabilities: ['notes'] } };

test('notes: asked for only with the switch on and a client that can show them', async () => {
    for (const [flag, client, wanted] of [[undefined, CAPABLE, false], ['yes', CAPABLE, false], ['true', ANDROID_OLD, false], ['true', ANDROID_NEW, false], ['true', CAPABLE, true]]) {
        if (flag === undefined) delete process.env.BUILD_NOTES_ENABLED; else process.env.BUILD_NOTES_ENABLED = flag;
        const g = await generate(newUser(), client, 'a salon page');
        assert.equal(g.body.notes === true, wanted, JSON.stringify([flag, client.caps]));
    }
});

test('notes: carried from the callback to the poll of a client that can show them, cleaned, and to nobody else', async () => {
    process.env.BUILD_NOTES_ENABLED = 'true';
    const g = await generate(newUser(), CAPABLE, 'a salon page');
    assert.equal((await done(g.body, { notes: { ...NOTES, other: 'x' } })).status, 200); await settle();
    const p = await get(`/api/projects/${g.projectId}/progress?notes=1`);
    assert.equal(p.status, 'ready');
    assert.deepEqual(p.notes, { changed: 'A booking form saved on this device.', unchecked: NOTES.unchecked, next: NOTES.next });
    assert.deepEqual((await get(`/api/projects/${g.projectId}/progress?notes=1`)).notes, p.notes, 'a second poll still has them');
    assert.ok(!('notes' in await get(`/api/projects/${g.projectId}/progress`)));
    assert.ok(!('notes' in await get(`/api/projects/${g.projectId}/progress?ask=1`)));
});

test('notes: a build without them, or with rubbish, reads as before', async () => {
    process.env.BUILD_NOTES_ENABLED = 'true';
    for (const notes of [undefined, 'text', { changed: 7 }]) {
        const g = await generate(newUser(), CAPABLE, 'a salon page');
        await done(g.body, { notes }); await settle();
        assert.ok(!('notes' in await get(`/api/projects/${g.projectId}/progress?notes=1`)));
    }
});
