import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
process.env.APP_EVENTS_TEST = '1';
process.env.COST_UNPROVED_GENERATE_PER_HOUR = '500'; process.env.COST_GUARD_MODE = 'off';
const { supabase } = await import('../../config/database.js');
const { _deps } = await import('../../lib/buildFailure.js');

// Questions that don't stop the build, end to end through the API with a fake database and a fake build worker (no network, no model).
let rows = new Map(); let events = []; let usage = []; let noColumn = false;
const matches = (row, filters) => filters.every(([op, col, val]) => (op === 'eq' ? row[col] === val : true));
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { if (q.op === 'insert') events.push(q.payload); return { data: [], error: null, count: 0 }; }
    if (q.table === 'subscription_usage') { if (q.op === 'insert') usage.push(q.payload); return { data: q.single ? { id: `u${usage.length}` } : [], error: null, count: 0 }; }
    if (q.table === 'users') return { data: { email: 'owner@example.com' }, error: null };
    if (q.table !== 'projects') return { data: null, error: null, count: 0 };
    const usesColumn = (q.payload && 'open_questions' in q.payload) || String(q.columns || '').includes('open_questions');
    if (noColumn && usesColumn) return { data: null, error: { code: '42703', message: 'column projects.open_questions does not exist' } };
    if (q.op === 'insert') { rows.set(q.payload.id, { created_at: new Date().toISOString(), updated_at: new Date().toISOString(), github_repo: 'app-1', ...q.payload }); return { data: { id: q.payload.id }, error: null }; }
    const hit = [...rows.values()].filter((r) => matches(r, q.filters));
    if (q.op === 'update') { hit.forEach((r) => Object.assign(r, structuredClone(q.payload))); return { data: hit.map((r) => ({ id: r.id })), error: null }; }
    if (q.single) return hit[0] ? { data: structuredClone(hit[0]), error: null } : { data: null, error: q.maybe ? null : { code: 'PGRST116' } };
    return { data: structuredClone(hit), error: null, count: hit.length };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const { default: projects } = await import('../../routes/projects.routes.js');
const { createOpenQuestionsRouter } = await import('../../routes/openQuestions.routes.js');

const realFetch = globalThis.fetch; let srv; let sent = []; let tweaks = [];
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.pathname === '/generate') { sent.push(JSON.parse(o.body)); return new Response('{}', { status: 202 }); }
        if (u.pathname === '/tweak') {
            let push;
            const stream = new ReadableStream({ start(c) { push = (e) => { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close(); }; } });
            tweaks.push({ words: JSON.parse(o.body).tweakDescription, done: () => push({ type: 'result', success: true, bundle: 'QkI=', commitSha: 'abc1234' }), fail: () => push({ type: 'error', error: 'builder broke' }) });
            return new Response(stream, { status: 200 });
        }
        return new Response('{}', { status: 200 });
    };
    _deps.report = () => {};
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.locals.proxyAdmin = { configured: false };
    app.use('/api/projects/:id/open-questions', createOpenQuestionsRouter({ maxPerMinute: 1000 }));
    app.use('/api/projects', projects);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const log = console.log, warn = console.warn, error = console.error;
beforeEach(() => { rows = new Map(); events = []; usage = []; sent = []; tweaks = []; noColumn = false; process.env.OPEN_QUESTIONS_ENABLED = 'true'; process.env.ASK_THEN_BUILD_ENABLED = 'true'; console.log = console.warn = console.error = () => {}; });
test.afterEach(() => { Object.assign(console, { log, warn, error }); });

const post = (p, body, headers = {}) => realFetch(`${srv.base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-owner', ...headers }, body: JSON.stringify(body) });
const get = async (p, headers = {}) => (await realFetch(`${srv.base}${p}`, { headers: { authorization: 'Bearer tok-owner', ...headers } })).json();
const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 15)); assert.ok(fn(), 'timed out'); };
const lines = async (r) => (await r.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
const named = (n) => events.filter((e) => e.event === n);
const SHOP = 'a small shop page where people can order by WhatsApp';
const CAPS = ['ask', 'notes', 'openQuestions'];

async function generate(caps = CAPS) {
    const n = sent.length;
    const r = await post('/api/projects/generate', { prompt: SHOP, userId: 'owner', capabilities: caps }, { 'x-platform': 'android' });
    const ev = await lines(r);
    await until(() => sent.length > n);
    return { id: ev.find((e) => e.type === 'queued')?.projectId, body: sent.at(-1) };
}
const ready = (body, openQuestions) => post(new URL(body.callbackUrl).pathname, { status: 'ready', bundle: 'QUJD', userId: 'owner', secret: body.callbackSecret, openQuestions });
async function built(report = { language: 'es', ids: ['shop.whatsapp_number', 'shop.products', 'nope'] }) {
    const g = await generate();
    assert.equal((await ready(g.body, report)).status, 200);
    return g;
}

test('only a client with the capability, with the switch on, gets a build that does not stop for questions', async () => {
    assert.equal((await generate()).body.openQuestions, true);
    assert.equal('openQuestions' in (await generate(['ask', 'notes'])).body, false, 'an older client keeps the question before the build');
    process.env.OPEN_QUESTIONS_ENABLED = 'false';
    assert.equal('openQuestions' in (await generate()).body, false);
});

test('the report is stored before the app reads as ready and shown in the request\'s language, recommended first', async () => {
    const { id } = await built();
    const s = rows.get(id).open_questions;
    assert.deepEqual(s.items.map((i) => [i.id, i.status]), [['shop.whatsapp_number', 'open'], ['shop.products', 'open']], 'unknown ids dropped');
    const p = await get(`/api/projects/${id}/progress?openQuestions=1`);
    assert.equal(p.status, 'ready');
    assert.equal(p.openQuestions.length, 2);
    const [wa] = p.openQuestions;
    assert.equal(wa.id, 'shop.whatsapp_number');
    assert.match(wa.question, /WhatsApp/);
    assert.notEqual(wa.question, 'What WhatsApp number should orders go to?', 'Spanish, not English');
    assert.equal(wa.options[0].recommended, true); assert.equal(wa.options[0].id, 'sample');
    assert.equal(wa.usingNow, wa.options[0].label);
    assert.ok(wa.free);
    assert.equal('openQuestions' in (await get(`/api/projects/${id}/progress`)), false, 'a client without the capability sees nothing new');
    const [sentEv] = named('open_questions_sent');
    assert.equal(sentEv.props.count, 2); assert.equal(sentEv.props.question_ids, 'shop.whatsapp_number,shop.products');
});

test('keeping the default makes no change; it cannot be answered twice', async () => {
    const { id } = await built();
    const r = await post(`/api/projects/${id}/open-questions/shop.products/keep`, {});
    assert.equal(r.status, 200);
    assert.equal((await r.json()).questions.find((q) => q.id === 'shop.products').status, 'kept');
    assert.equal(tweaks.length, 0);
    assert.equal((await post(`/api/projects/${id}/open-questions/shop.products/keep`, {})).status, 409);
    assert.equal((await post(`/api/projects/${id}/open-questions/nope/keep`, {})).status, 404);
    assert.equal((await post(`/api/projects/${id}/open-questions/shop.products/keep`, {}, { authorization: 'Bearer tok-stranger' })).status, 403);
    assert.equal(named('open_question_answered')[0].props.answer_how, 'keep');
});

test('another answer is a follow-up change with the catalogue\'s words, not counted, then marked answered', async () => {
    const { id } = await built();
    const r = post(`/api/projects/${id}/tweak`, { userId: 'owner', tweakDescription: '+34 600 123 456', openAnswer: { questionId: 'shop.whatsapp_number', text: '+34 600 123 456' } });
    await until(() => tweaks.length === 1);
    assert.match(tweaks[0].words, /WHATSAPP_NUMBER = '34600123456'/);
    assert.equal(rows.get(id).open_questions.items[0].status, 'changing');
    tweaks[0].done();
    const ev = await lines(await r);
    const result = ev.find((e) => e.type === 'result');
    assert.ok(result);
    assert.equal(result.openQuestions[0].status, 'answered');
    assert.equal(usage.filter((u) => u.action_type !== 'generation').length, 0, 'not counted against the person\'s changes');
    assert.equal(rows.get(id).open_questions.items[0].status, 'answered');
    // answered: a second answer is refused before anything runs
    assert.equal((await post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'shop.whatsapp_number', option: 'copy' } })).status, 409);
});

test('the default sent as a change, a number that is not one, or an unknown question are refused', async () => {
    const { id } = await built();
    assert.equal((await post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'shop.whatsapp_number', option: 'sample' } })).status, 400);
    assert.equal((await post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'shop.whatsapp_number', text: 'soon' } })).status, 400);
    assert.equal((await post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'game.scores', option: 'shared' } })).status, 404);
    assert.equal(tweaks.length, 0);
});

test('a failed change opens the question again', async () => {
    const { id } = await built();
    const r = post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'shop.whatsapp_number', option: 'copy' } });
    await until(() => tweaks.length === 1);
    tweaks[0].fail();
    await (await r).text();
    await until(() => rows.get(id).open_questions.items[0].status === 'open');
});

test('two answers in a row: the second waits for the first change, then runs on its own', async () => {
    const { id } = await built();
    const a = post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'shop.whatsapp_number', option: 'copy' } });
    await until(() => tweaks.length === 1);
    const b = post(`/api/projects/${id}/tweak`, { userId: 'owner', openAnswer: { questionId: 'shop.products', text: 'sourdough bread and cinnamon buns' } });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(tweaks.length, 1, 'the second has not started');
    tweaks[0].done();
    await (await a).text();
    await until(() => tweaks.length === 2);
    assert.match(tweaks[1].words, /sourdough bread and cinnamon buns/);
    tweaks[1].done();
    const ev = await lines(await b);
    assert.deepEqual(ev.find((e) => e.type === 'result').openQuestions.map((q) => q.status), ['answered', 'answered']);
});

test('without the column (migration not applied) builds and changes work and no questions appear', async () => {
    noColumn = true;
    const { id } = await built();
    assert.equal(rows.get(id).status, 'ready');
    assert.equal('openQuestions' in (await get(`/api/projects/${id}/progress?openQuestions=1`)), false);
    assert.deepEqual(await get(`/api/projects/${id}/open-questions`), { questions: [] });
});
