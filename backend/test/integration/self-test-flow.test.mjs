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
const { suggestionPrefs } = await import('../../lib/suggestionPrefsInstance.js');

// The self-test of a new app (lib/selfTest.js) through the API, with a fake database and a fake build worker: no network, no model.
// (Set-up copied from collab-flow.test.mjs.)
let userRows = {};
let planReply; let planAsked; let tweakWorker; let rows = new Map(); let events = []; let noColumn = false; let usage = [];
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
    if (q.table === 'subscription_usage') {
        if (q.op === 'insert') { const row = { id: `use-${usage.length + 1}-${Math.random()}`, ...q.payload }; usage.push(row); return { data: { id: row.id }, error: null }; }
        if (q.op === 'delete') { usage = usage.filter((u) => !matches(u, q.filters)); return { data: [], error: null }; }
        const mine = usage.filter((u) => matches(u, q.filters));
        return { data: mine, error: null, count: mine.length };
    }
    if (q.table === 'users') { const r = userRows[q.filters.find((f) => f[0] === 'eq' && f[1] === 'user_id')?.[2]]; return { data: r ?? null, error: null }; }
    if (q.table !== 'projects') return { data: null, error: null, count: 0 };
    const usesColumn = (q.payload && 'build_question' in q.payload) || q.filters.some((f) => String(f[1]).includes('build_question'));
    if (noColumn && usesColumn) return { data: null, error: MISSING };
    if (q.op === 'insert') { rows.set(q.payload.id, { created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...q.payload }); return { data: { id: q.payload.id }, error: null }; }
    const hit = [...rows.values()].filter((r) => matches(r, q.filters));
    if (q.op === 'delete') { hit.forEach((r) => rows.delete(r.id)); return { data: [], error: null }; }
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
        if (u.hostname === 'api.anthropic.com') { planAsked = JSON.parse(o.body); return new Response(JSON.stringify(planReply), { status: 200 }); }
        if (u.hostname === 'worker.test' && u.pathname === '/tweak') return tweakWorker(JSON.parse(o.body));
        if (u.hostname === 'worker.test' && u.pathname === '/generate') { const body = JSON.parse(o.body); sent.push(body); return worker(body); }
        return new Response('{}', { status: 200 });
    };
    _deps.report = () => {};
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.verifyUser = async (req) => req.get('x-test-user') || null; app.use('/api/projects', projects); srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { userRows = {}; suggestionPrefs._clear(); rows = new Map(); events = []; sent = []; noColumn = false; worker = () => new Response('{}', { status: 202 }); process.env.ASK_THEN_BUILD_ENABLED = 'true'; delete process.env.BUILD_NOTES_ENABLED; delete process.env.ANSWERS_ENABLED; delete process.env.SELF_TEST_ENABLED; usage = []; });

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

const REPORT = { v: 1, ran: true, kind: 'persist', lang: 'en', items: [{ id: 'opens', status: 'passed', code: 'opens_ok' }, { id: 'fits', status: 'passed', code: 'fits_phone' }, { id: 'main', status: 'repaired', code: 'kept_after_reload', was: 'lost_after_reload' }, { id: 'second', status: 'not_tested', code: 'no_second_action' }], untested: ['email_codes'], repair: 'adopted' };
const LISTER = { headers: { 'x-platform': 'android' }, caps: { capabilities: ['notes', 'selfTest'] } };

test('self-test: stored from the callback and given, in words, to a client that shows the list', async () => {
    process.env.BUILD_NOTES_ENABLED = 'true'; process.env.SELF_TEST_ENABLED = 'true';
    const g = await generate(newUser(), LISTER, 'a habit tracker');
    assert.equal((await done(g.body, { notes: NOTES, check: { browser: 'passed', unresolved: 0 }, selfTest: { ...REPORT, junk: '<x>' } })).status, 200); await settle();
    assert.equal(rows.get(g.projectId).build_check.selfTest.items[2].status, 'repaired');
    const p = await get(`/api/projects/${g.projectId}/progress?notes=1&selfTest=1&lang=de`);
    assert.equal(p.selfTest.lang, 'en', 'the request was in English: the list is too');
    assert.deepEqual(p.selfTest.tested.map((x) => x.status), ['passed', 'passed', 'repaired']);
    assert.match(p.selfTest.tested[2].text, /^Fixed automatically: An entry was added, but it was gone/);
    assert.deepEqual(p.selfTest.untested, ['A second action, such as marking an entry done or deleting it.', 'Real sign-in emails (the test used a test account).']);
    assert.equal(p.selfTest.headings.untested, "Couldn't test");
    assert.equal(p.notes.unchecked, NOTES.unchecked, 'the list is not repeated in the notes');
    const unknownLang = await get(`/api/projects/${g.projectId}/progress?notes=1&selfTest=1`);
    assert.ok(unknownLang.selfTest);
});

test('self-test: a client that shows only notes gets one paragraph at the head of "unchecked"', async () => {
    process.env.BUILD_NOTES_ENABLED = 'true'; process.env.SELF_TEST_ENABLED = 'true';
    const g = await generate(newUser(), CAPABLE, 'a habit tracker');
    await done(g.body, { notes: NOTES, selfTest: REPORT }); await settle();
    const p = await get(`/api/projects/${g.projectId}/progress?notes=1`);
    assert.ok(!('selfTest' in p));
    assert.match(p.notes.unchecked, /^Tried on a phone-sized screen: It opens without errors\..*Couldn't test: .* Not tried yet: press Save\.$/);
});

test('self-test: with the switch off nothing is stored or sent, and the notes are as before', async () => {
    process.env.BUILD_NOTES_ENABLED = 'true';
    const g = await generate(newUser(), LISTER, 'a habit tracker');
    await done(g.body, { notes: NOTES, selfTest: REPORT }); await settle();
    assert.equal(rows.get(g.projectId).build_check, undefined);
    const p = await get(`/api/projects/${g.projectId}/progress?notes=1&selfTest=1`);
    assert.ok(!('selfTest' in p));
    assert.equal(p.notes.unchecked, NOTES.unchecked);
});

test('self-test: the website gets the list with a build on an open stream, in the request\'s language', async () => {
    process.env.BUILD_NOTES_ENABLED = 'true'; process.env.SELF_TEST_ENABLED = 'true';
    worker = () => new Response(`data: ${JSON.stringify({ type: 'result', success: true, bundle: 'UEs', notes: NOTES, selfTest: { ...REPORT, lang: 'es' } })}\n\n`, { status: 200 });
    const g = await generate(newUser(), { headers: {}, caps: { capabilities: ['notes', 'selfTest'] } }, 'una app de hábitos', { stream: true });
    const result = g.lines.find((e) => e.type === 'result');
    assert.equal(result.selfTest.lang, 'es');
    assert.equal(result.selfTest.machine, true);
    assert.equal(result.notes.unchecked, NOTES.unchecked);
    await until(() => rows.get(g.projectId)?.build_check?.selfTest);
    const old = await generate(newUser(), { headers: {}, caps: { capabilities: ['notes'] } }, 'una app de hábitos', { stream: true });
    const r2 = old.lines.find((e) => e.type === 'result');
    assert.ok(!('selfTest' in r2));
    assert.ok(r2.notes.unchecked.length > NOTES.unchecked.length, 'the paragraph leads the notes');
});

test('build notices survive the callback and match the stream without leaking worker data', async (t) => {
    process.env.SELF_TEST_ENABLED = 'false';
    process.env.BUILD_NOTES_ENABLED = 'true';
    process.env.BUILD_REPORT_ENABLED = 'true';
    t.after(() => { delete process.env.BUILD_REPORT_ENABLED; });
    const check = { browser: 'unavailable', reason: 'timeout', picture: 'not_sent', secret: 'private' };
    const g = await generate(newUser(), CAPABLE);
    assert.equal((await done(g.body, { notes: NOTES, check })).status, 200);
    await settle();
    const path = '/api/projects/' + g.projectId + '/progress';
    const p = await get(path + '?notes=1');
    assert.match(p.notes.unchecked, /timed out.*reference picture.*press Save/);
    assert.equal(rows.get(g.projectId).build_check.picture, 'not_sent');
    assert.ok(!('secret' in rows.get(g.projectId).build_check));
    assert.ok(!(await get(path)).notes);
    worker = () => new Response('data: ' + JSON.stringify({ type: 'result', success: true, bundle: 'UEs', notes: NOTES, check }) + '\n\n');
    const stream = await generate(newUser(), { headers: {}, caps: CAPABLE.caps }, REQUEST, { stream: true });
    assert.equal(stream.lines.find(e => e.type === 'result').notes.unchecked, p.notes.unchecked);
    process.env.BUILD_REPORT_ENABLED = 'false';
    assert.equal((await get(path + '?notes=1')).notes.unchecked, NOTES.unchecked);
});
