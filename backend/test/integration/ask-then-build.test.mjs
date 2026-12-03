import './../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
process.env.APP_EVENTS_TEST = '1';
const { supabase } = await import('../../config/database.js');
const { _deps } = await import('../../lib/buildFailure.js');
const { createAskSweep } = await import('../../lib/askFlow.js');

// "Ask, then build" end to end through the API, with a fake database and a fake build worker: no network, no model.
let rows = new Map(); let events = []; let noColumn = false;
const MISSING = { code: '42703', message: 'column projects.build_question does not exist' };
const valueOf = (row, col) => (col.startsWith('build_question->>') ? row.build_question?.[col.slice('build_question->>'.length)] : row[col]);
const matches = (row, filters) => filters.every(([op, col, val]) => {
    if (op === 'eq') return valueOf(row, col) === val;
    if (op === 'is') return (valueOf(row, col) ?? null) === val;
    if (op === 'lt') return String(valueOf(row, col)) < String(val);
    if (op === 'gte') return String(valueOf(row, col)) >= String(val);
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
beforeEach(() => { rows = new Map(); events = []; sent = []; noColumn = false; worker = () => new Response('{}', { status: 202 }); process.env.ASK_THEN_BUILD_ENABLED = 'true'; });

const quiet = async (fn) => { const { error, log, warn } = console; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { Object.assign(console, { error, log, warn }); } };
const post = (p, body, headers = {}) => quiet(() => realFetch(`${srv.base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
const get = async (p) => (await quiet(() => realFetch(`${srv.base}${p}`))).json();
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn(), 'timed out'); };
const settle = () => new Promise((r) => setTimeout(r, 60));
let users = 0; const newUser = () => `ask-user-${++users}-abcdef`;
const REQUEST = 'an app that turns on the lights in my house';
const QUESTION = { question: 'I cannot reach devices in your house. What would help?', options: [{ label: 'Checklist', result: 'A list you tick by hand; it controls nothing.' }, { label: 'Pretend panel', result: 'A practice panel with made-up lights.' }], replyHint: 'Add the number to your request and send it again.' };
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
const callback = (body, question = QUESTION) => post(new URL(body.callbackUrl).pathname + new URL(body.callbackUrl).search, { status: 'question', question, userId: body.userId, secret: body.callbackSecret });
async function asked(userId = newUser(), client = ANDROID_NEW) {
    const g = await generate(userId, client);
    assert.equal((await callback(g.body)).status, 200); await settle();
    return { userId, id: g.projectId, g };
}
const named = (name) => events.filter((e) => e.event === name);

test('flag off: the worker is never asked to ask and nothing about the request changes', async () => {
    delete process.env.ASK_THEN_BUILD_ENABLED;
    const g = await generate(newUser());
    assert.equal('ask' in g.body, false); assert.equal(g.body.prompt, REQUEST);
    assert.equal(new URL(g.body.callbackUrl).search, '');
});

test('who may be asked: capable clients, the Android app and the website; not iOS, SMS or scripts', async () => {
    assert.equal((await generate(newUser(), ANDROID_NEW)).body.ask, true);
    assert.equal((await generate(newUser(), ANDROID_OLD)).body.ask, true);
    assert.equal((await generate(newUser(), { headers: { 'x-platform': 'web' }, caps: {} })).body.ask, true);
    assert.equal((await generate(newUser(), { headers: { 'x-platform': 'ios' }, caps: {} })).body.ask, undefined);
    assert.equal((await generate(newUser(), { headers: {}, caps: {} }, REQUEST, { source: 'sms' })).body.ask, undefined);
    assert.equal((await generate(newUser(), { headers: {}, caps: {} })).body.ask, undefined);
    assert.equal((await generate(newUser(), { headers: {}, caps: { capabilities: ['ask'] } }, REQUEST, { source: 'telegram' })).body.ask, true);
});

test('a question is stored, counted, and shown to a client that can show it', async () => {
    const { id } = await asked();
    assert.equal(rows.get(id).status, 'question'); assert.equal(rows.get(id).build_question.base, REQUEST);
    const p = await get(`/api/projects/${id}/progress?ask=1`);
    assert.equal(p.status, 'question'); assert.equal(p.question.round, 1);
    assert.deepEqual(p.question.options, QUESTION.options); assert.equal(p.question.question, QUESTION.question);
    const [shown] = named('question_shown');
    assert.equal(shown.props.question_ui, 'native'); assert.equal(shown.props.option_count, 2); assert.equal(shown.props.source, 'android');
    assert.equal(named('build_failed').length, 0); assert.equal(named('build_ready').length, 0);
    assert.ok(!JSON.stringify(events).includes('lights'), 'no request or question text in events');
});

test('an installed app that cannot show it sees a stopped build whose message is the question', async () => {
    const { id, userId } = await asked(newUser(), ANDROID_OLD);
    const p = await get(`/api/projects/${id}/progress`);
    assert.equal(p.status, 'failed'); assert.equal(p.question, undefined);
    assert.equal(p.error, `${QUESTION.question}\n\n1. Checklist: A list you tick by hand; it controls nothing.\n2. Pretend panel: A practice panel with made-up lights.\n\n${QUESTION.replyHint}`);
    assert.equal((await get(`/api/projects/my?userId=${userId}`)).projects[0].status, 'failed');
    assert.equal((await get(`/api/projects/my?userId=${userId}&ask=1`)).projects[0].status, 'question');
    assert.equal(named('question_shown')[0].props.question_ui, 'text');
});

test('that app answers by adding the option number to its request: that option is built, and nothing more is asked', async () => {
    const { userId, id } = await asked(newUser(), ANDROID_OLD);
    const g = await generate(userId, ANDROID_OLD, `${REQUEST}\n2`); await settle();
    assert.equal(g.body.ask, undefined);
    assert.match(g.body.prompt, /^an app that turns on the lights in my house\n\nBefore building/);
    assert.match(g.body.prompt, /The person chose: Pretend panel \(A practice panel with made-up lights\.\)/);
    assert.ok(rows.get(id).build_question.closedAt);
    assert.equal(rows.get(g.projectId).build_question.answers.length, 1);
    assert.equal(named('question_option_chosen')[0].props.option_index, 1);
    assert.equal(named('build_started').at(-1).props.build_kind, 'answer');
});

test('a different request from the same person is not taken for an answer', async () => {
    const { userId, id } = await asked(newUser(), ANDROID_OLD);
    const g = await generate(userId, ANDROID_OLD, 'a snake game'); await settle();
    assert.equal(g.body.prompt, 'a snake game'); assert.equal(g.body.ask, true); assert.equal(rows.get(id).build_question.closedAt, undefined);
});

test('answering with an option builds it in the same project; only one answer wins; the result is counted', async () => {
    const { userId, id } = await asked();
    const bad = [[{ userId }, 400], [{ userId, option: 0, text: 'both' }, 400], [{ userId, option: 7 }, 400], [{ userId, text: 'see https://x.test' }, 400], [{ userId: newUser(), option: 0 }, 403], [{ userId, option: 0, round: 9 }, 409]];
    for (const [body, status] of bad) assert.equal((await post(`/api/projects/${id}/answer`, body, ANDROID_NEW.headers)).status, status, JSON.stringify(body));
    assert.equal(rows.get(id).status, 'question');
    const n = sent.length; const before = rows.get(id).created_at;
    await settle();
    const [a, b] = await Promise.all([0, 0].map(() => post(`/api/projects/${id}/answer`, { userId, option: 0, round: 1, capabilities: ['ask'], referenceImage: 'QUJD' }, ANDROID_NEW.headers)));
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    await until(() => sent.length > n); await settle();
    assert.equal(sent.length, n + 1);
    const body = sent.at(-1);
    assert.equal(body.ask, undefined, 'a chosen option is built, not questioned');
    assert.equal(body.projectId, id); assert.equal(body.referenceImage, 'QUJD');
    assert.match(body.prompt, /The person chose: Checklist/);
    assert.equal(rows.get(id).status, 'building'); assert.ok(rows.get(id).created_at > before, 'the stuck-build sweep measures this build');
    assert.equal((await get(`/api/projects/${id}/progress?ask=1`)).status, 'building');
    assert.equal(named('question_option_chosen').length, 1);
    await post(new URL(body.callbackUrl).pathname, { status: 'ready', bundle: 'QUJD', userId, secret: body.callbackSecret }); await settle();
    assert.equal(rows.get(id).status, 'ready');
    assert.equal(named('build_ready')[0].props.build_kind, 'answer');
});

test('a typed answer may be asked about again, up to three questions, then it is built', async () => {
    const { userId, id } = await asked();
    for (const [round, asksAgain] of [[1, true], [2, true], [3, false]]) {
        const n = sent.length;
        assert.equal((await post(`/api/projects/${id}/answer`, { userId, text: `my own wish ${round}`, capabilities: ['ask'] }, ANDROID_NEW.headers)).status, 200);
        await until(() => sent.length > n);
        assert.equal(sent.at(-1).ask === true, asksAgain, `round ${round}`);
        assert.match(sent.at(-1).prompt, new RegExp(`in their own words: my own wish ${round}`));
        if (asksAgain) { await callback(sent.at(-1)); await settle(); assert.equal(rows.get(id).build_question.round, round + 1); assert.equal(rows.get(id).build_question.base, REQUEST); }
    }
    assert.equal(named('question_free_text').length, 3);
});

test('answering still works after the feature is switched off, without asking again', async () => {
    const { userId, id } = await asked();
    delete process.env.ASK_THEN_BUILD_ENABLED;
    const n = sent.length;
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, text: 'a plain list', capabilities: ['ask'] }, ANDROID_NEW.headers)).status, 200);
    await until(() => sent.length > n); assert.equal(sent.at(-1).ask, undefined);
});

test('a refused dispatch fails the build, and retry builds the same choice', async () => {
    const { userId, id } = await asked();
    worker = () => new Response('{"error":"nope"}', { status: 400 });
    await post(`/api/projects/${id}/answer`, { userId, option: 1 }, ANDROID_NEW.headers);
    await until(() => rows.get(id).status === 'failed');
    worker = () => new Response('{}', { status: 202 });
    const n = sent.length;
    assert.equal((await post(`/api/projects/${id}/retry`, { userId }, ANDROID_NEW.headers)).status, 200);
    await until(() => sent.length > n);
    assert.match(sent.at(-1).prompt, /The person chose: Pretend panel/); assert.equal(sent.at(-1).ask, undefined);
});

test('a repeated question callback changes nothing', async () => {
    const { id, g } = await asked();
    await callback(g.body); await settle();
    assert.equal(rows.get(id).build_question.round, 1); assert.equal(named('question_shown').length, 1); assert.equal(rows.get(id).status, 'question');
});

test('an unusable question, or no column to keep it in, fails the build instead of losing it', async () => {
    const a = await generate(newUser());
    await callback(a.body, { question: 'only one?', options: [{ label: 'a' }] }); await settle();
    assert.equal(rows.get(a.projectId).status, 'failed');
    noColumn = true;
    const b = await generate(newUser());
    await callback(b.body); await settle();
    assert.equal(rows.get(b.projectId).status, 'failed'); assert.equal(named('question_shown').length, 0);
});

test('stream path (the website): a capable client gets the question event, an old tab gets the text', async () => {
    worker = () => new Response(`data: ${JSON.stringify({ type: 'question', question: QUESTION })}\n\n`, { status: 200 });
    for (const caps of [{ capabilities: ['ask'] }, {}]) {
        const g = await generate(newUser(), { headers: { 'x-platform': 'web' }, caps }, REQUEST, { stream: true });
        const last = g.lines.at(-1);
        if (caps.capabilities) { assert.equal(last.type, 'question'); assert.equal(last.projectId, g.projectId); assert.equal(last.question.options.length, 2); }
        else { assert.equal(last.type, 'error'); assert.match(last.error, /1\. Checklist/); }
        await settle();
        assert.equal(rows.get(g.projectId).status, 'question');
    }
    assert.equal(named('build_failed').length, 0); assert.equal(named('question_shown').length, 2);
});

test('a question left unanswered for a day is counted as abandoned once', async () => {
    const { id } = await asked();
    const sweepAt = (ms) => createAskSweep({ client: supabase, emit: (event, o) => events.push({ event, ...o }), now: () => Date.now() + ms })();
    assert.equal(await sweepAt(60_000), 0);
    assert.equal(await sweepAt(25 * 3600_000), 1);
    assert.equal(await sweepAt(26 * 3600_000), 0);
    assert.equal(named('question_abandoned').length, 1); assert.ok(rows.get(id).build_question.abandonedAt);
});
