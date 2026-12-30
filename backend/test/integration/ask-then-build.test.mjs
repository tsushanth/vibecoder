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
    if (op === 'gt') return String(valueOf(row, col)) > String(val);
    if (op === 'in') return val.includes(valueOf(row, col));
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
const { default: projects, answerStaleQuestions } = await import('../../routes/projects.routes.js');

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
beforeEach(() => { rows = new Map(); events = []; sent = []; noColumn = false; worker = () => new Response('{}', { status: 202 }); process.env.ASK_THEN_BUILD_ENABLED = 'true'; delete process.env.BEST_DEFAULT_ENABLED; delete process.env.BEST_DEFAULT_TIMEOUT_MS; delete process.env.CHANGE_STALL_WATCH; });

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

test('only a client that says it can show a question is asked; every other client builds exactly as with the feature off', async () => {
    const others = [[ANDROID_OLD, {}], [{ headers: { 'x-platform': 'web' }, caps: {} }, {}], [{ headers: { 'x-platform': 'web' }, caps: {} }, { stream: true }], [{ headers: { 'x-platform': 'ios' }, caps: {} }, {}], [{ headers: {}, caps: {} }, { source: 'sms' }], [{ headers: {}, caps: {} }, {}]];
    const shape = ({ body }) => ({ ...body, userId: 'U', projectId: 'P', ...(body.callbackUrl && { callbackUrl: body.callbackUrl.replace(body.projectId, 'P') }) });
    for (const [client, extra] of others) {
        const on = await generate(newUser(), client, REQUEST, extra);
        delete process.env.ASK_THEN_BUILD_ENABLED;
        const off = await generate(newUser(), client, REQUEST, extra);
        process.env.ASK_THEN_BUILD_ENABLED = 'true';
        assert.equal('ask' in on.body, false, JSON.stringify([client, extra]));
        assert.deepEqual(shape(on), shape(off));
    }
    assert.equal((await generate(newUser(), ANDROID_NEW)).body.ask, true);
    assert.equal((await generate(newUser(), { headers: { 'x-platform': 'web' }, caps: { capabilities: ['ask'] } })).body.ask, true);
    assert.equal((await generate(newUser(), { headers: {}, caps: { capabilities: ['ask'] } }, REQUEST, { source: 'telegram' })).body.ask, true);
});

test('a question is stored, counted, and shown to a client that can show it', async () => {
    const { id } = await asked();
    assert.equal(rows.get(id).status, 'question'); assert.equal(rows.get(id).build_question.base, REQUEST);
    const p = await get(`/api/projects/${id}/progress?ask=1`);
    assert.equal(p.status, 'question'); assert.equal(p.question.round, 1);
    assert.deepEqual(p.question.options, QUESTION.options); assert.equal(p.question.question, QUESTION.question);
    const [shown] = named('question_shown');
    assert.equal(shown.props.option_count, 2); assert.equal(shown.props.source, 'android');
    assert.equal(named('build_failed').length, 0); assert.equal(named('build_ready').length, 0);
    assert.ok(!JSON.stringify(events).includes('lights'), 'no request or question text in events');
});

test('an older client on the same account never sees the question: not listed, and no question text if it looks it up', async () => {
    const { id, userId } = await asked();
    assert.deepEqual((await get(`/api/projects/my?userId=${userId}`)).projects, []);
    assert.equal((await get(`/api/projects/my?userId=${userId}&ask=1`)).projects[0].status, 'question');
    const p = await get(`/api/projects/${id}/progress`);
    assert.equal(p.status, 'failed'); assert.equal(p.question, undefined); assert.equal(p.error, 'Build failed. Please retry.');
    assert.ok(!JSON.stringify(p).includes('Checklist'));
});

test('a "question waiting" push is asked for only when the question came from the Android app', async () => {
    for (const [client, extra, query] of [[ANDROID_NEW, {}, '?notify=1'], [{ headers: { 'x-platform': 'web' }, caps: { capabilities: ['ask'] } }, {}, ''], [{ headers: {}, caps: { capabilities: ['ask'] } }, { source: 'telegram' }, '']]) {
        assert.equal(new URL((await generate(newUser(), client, REQUEST, extra)).body.callbackUrl).search, query);
    }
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

test('stream path (the website): a capable client gets the question event and nothing is reported failed', async () => {
    worker = () => new Response(`data: ${JSON.stringify({ type: 'question', question: QUESTION })}\n\n`, { status: 200 });
    const g = await generate(newUser(), { headers: { 'x-platform': 'web' }, caps: { capabilities: ['ask'] } }, REQUEST, { stream: true });
    const last = g.lines.at(-1);
    assert.equal(last.type, 'question'); assert.equal(last.projectId, g.projectId); assert.equal(last.question.options.length, 2);
    await settle();
    assert.equal(rows.get(g.projectId).status, 'question');
    assert.equal(named('build_failed').length, 0); assert.equal(named('question_shown').length, 1);
});

test('a question left unanswered for a day is counted as abandoned once', async () => {
    const { id } = await asked();
    const sweepAt = (ms) => createAskSweep({ client: supabase, emit: (event, o) => events.push({ event, ...o }), now: () => Date.now() + ms })();
    assert.equal(await sweepAt(60_000), 0);
    assert.equal(await sweepAt(25 * 3600_000), 1);
    assert.equal(await sweepAt(26 * 3600_000), 0);
    assert.equal(named('question_abandoned').length, 1); assert.ok(rows.get(id).build_question.abandonedAt);
});

// ---------------------------------------------------------------- questions nobody answers (answerStaleQuestions)
const HOUR = 3600_000;
const sweepAt = (ms) => quiet(() => answerStaleQuestions({ now: () => Date.now() + ms }));
const age = (id, ms) => { const r = rows.get(id); const t = (iso) => new Date(Date.parse(iso) - ms).toISOString(); r.created_at = t(r.created_at); r.build_question.askedAt = t(r.build_question.askedAt); };

test('a question left open for 30 minutes is built with its first option, in the same project, once', async () => {
    const { id, userId } = await asked();
    assert.equal(rows.get(id).source_channel, 'android');
    assert.deepEqual(await sweepAt(10 * 60_000), { built: 0, closed: 0, deferred: 0 }, 'not before 30 minutes');
    const n = sent.length;
    assert.deepEqual(await sweepAt(31 * 60_000), { built: 1, closed: 0, deferred: 0 });
    await until(() => sent.length > n);
    const body = sent.at(-1);
    assert.equal(body.projectId, id); assert.equal(body.userId, userId);
    assert.ok(body.prompt.startsWith(REQUEST) && body.prompt.includes('The person chose: Checklist'), body.prompt);
    assert.equal('ask' in body, false, 'a chosen option is never asked about again');
    assert.equal(new URL(body.callbackUrl).search, '?auto=1', 'a fresh question gets the ready push that names the option');
    assert.equal(rows.get(id).status, 'building'); assert.ok(rows.get(id).build_question.autoAnsweredAt);
    await settle();
    const [auto] = named('question_auto_answered');
    assert.equal(auto.props.option_index, 0); assert.equal(auto.props.option_count, 2); assert.ok(auto.props.duration_ms >= 30 * 60_000);
    assert.equal(named('build_started').at(-1).props.build_kind, 'answer');
    assert.deepEqual(await sweepAt(40 * 60_000), { built: 0, closed: 0, deferred: 0 }, 'settled once');
    // the person can still not answer it twice: the question is gone
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, option: 1, round: 1 }, ANDROID_NEW.headers)).status, 409);
});

test('an older question followed by another build of the same person is closed, not built; their latest one is built', async () => {
    const userId = newUser();
    const first = await asked(userId);
    age(first.id, 5 * 60_000); // they tapped "Edit prompt" and sent it again a few minutes later
    const second = await asked(userId);
    const n = sent.length;
    assert.deepEqual(await sweepAt(31 * 60_000), { built: 1, closed: 1, deferred: 0 });
    assert.equal(rows.get(first.id).status, 'failed'); assert.equal(rows.get(first.id).error_reason, 'QUESTION_SUPERSEDED');
    assert.equal(rows.get(second.id).status, 'building');
    await until(() => sent.length > n);
    assert.equal(sent.length, n + 1); assert.equal(sent.at(-1).projectId, second.id);
    assert.equal(named('question_superseded').length, 1); assert.equal(named('build_failed').length, 0, 'closing is not a failure');
});

test('a backlog question (older than a day) is built without the ready push', async () => {
    const { id } = await asked();
    age(id, 3 * 24 * HOUR);
    const n = sent.length;
    assert.equal((await sweepAt(0)).built, 1);
    await until(() => sent.length > n);
    assert.equal(new URL(sent.at(-1).callbackUrl).searchParams.get('quiet'), '1');
});

test('off switch, other channels and a refused dispatch', async () => {
    const a = await asked();
    process.env.QUESTION_AUTO_ANSWER = 'off';
    try { assert.deepEqual(await sweepAt(HOUR), { built: 0, closed: 0, deferred: 0 }); } finally { delete process.env.QUESTION_AUTO_ANSWER; }
    assert.equal(rows.get(a.id).status, 'question');
    // the worker is full: nothing started, so the question stays open, unchanged, for the next run; no failed build
    const before = structuredClone(rows.get(a.id));
    await settle();
    const counts = () => [named('build_failed').length, named('question_auto_answered').length, named('build_started').filter((e) => e.props.build_kind === 'answer').length];
    const was = counts();
    worker = () => new Response('{}', { status: 429 });
    assert.deepEqual(await sweepAt(HOUR), { built: 0, closed: 0, deferred: 1 });
    assert.equal(rows.get(a.id).status, 'question');
    assert.deepEqual(rows.get(a.id).build_question, before.build_question); assert.equal(rows.get(a.id).created_at, before.created_at);
    await settle();
    assert.deepEqual(counts(), was, 'nothing started, nothing failed');
    // room again: built on the next run
    worker = () => new Response('{}', { status: 202 });
    assert.deepEqual(await sweepAt(HOUR), { built: 1, closed: 0, deferred: 0 });
    assert.equal(rows.get(a.id).status, 'building');
    // a real refusal (not "busy") is still a failed build
    const b = await asked();
    worker = () => new Response('{}', { status: 400 });
    assert.equal((await sweepAt(HOUR)).built, 1);
    await until(() => rows.get(b.id).status === 'failed');
});

test('one auto-build per run, so open questions never fill the worker; closing still goes on', async () => {
    const a = await asked(); const b = await asked(); const c = await asked();
    const n = sent.length;
    assert.deepEqual(await sweepAt(HOUR), { built: 1, closed: 0, deferred: 0 });
    await settle();
    assert.equal(sent.length, n + 1);
    assert.deepEqual([a, b, c].map((x) => rows.get(x.id).status), ['building', 'question', 'question'], 'oldest first');
    assert.deepEqual(await sweepAt(HOUR), { built: 1, closed: 0, deferred: 0 });
    assert.deepEqual(await sweepAt(HOUR), { built: 1, closed: 0, deferred: 0 });
    assert.equal(rows.get(c.id).status, 'building');
});

test('a fresh auto-built app shows the notice and its question; the person can switch to another option once, in the same project', async () => {
    const { id, userId } = await asked();
    await sweepAt(31 * 60_000);
    const bq = rows.get(id).build_question;
    assert.equal(bq.autoFresh, true);
    // the build comes back ready
    assert.equal((await post(`/api/projects/${id}/build-complete?auto=1`, { status: 'ready', bundle: 'UEsDBA==', userId, secret: sent.at(-1).callbackSecret })).status, 200);
    await settle();
    assert.equal(rows.get(id).status, 'ready');
    const listed = (await get(`/api/projects/my?userId=${userId}&ask=1`)).projects[0];
    assert.equal(listed.autoChoice.label, 'Checklist'); assert.equal(listed.autoChoice.chosen, 0);
    assert.equal(listed.autoChoice.notice, "You didn't answer, so we built the first option: Checklist. Tap to change it.");
    assert.equal(listed.build_question, undefined, 'the stored state is not handed out');
    assert.equal((await get(`/api/projects/my?userId=${userId}`)).projects[0].autoChoice, undefined, 'only a client that can ask');
    assert.equal((await get(`/api/projects/${id}/progress?ask=1`)).autoChoice.round, 1);
    // the same option, or typed words, are refused; another option rebuilds it
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, option: 0, round: 1 }, ANDROID_NEW.headers)).status, 400);
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, text: 'something', round: 1 }, ANDROID_NEW.headers)).status, 400);
    const n = sent.length;
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, option: 1, round: 1 }, ANDROID_NEW.headers)).status, 200);
    await until(() => sent.length > n);
    assert.ok(sent.at(-1).prompt.includes('The person chose: Pretend panel') && !sent.at(-1).prompt.includes('Checklist'), sent.at(-1).prompt);
    assert.equal(rows.get(id).status, 'building'); assert.ok(rows.get(id).build_question.changedAt);
    rows.get(id).status = 'ready';
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, option: 0, round: 1 }, ANDROID_NEW.headers)).status, 409, 'changed once');
    assert.equal((await get(`/api/projects/my?userId=${userId}&ask=1`)).projects[0].autoChoice, undefined);
});

test('a backlog auto-build carries no notice and cannot be reopened', async () => {
    const { id, userId } = await asked();
    age(id, 3 * 24 * HOUR);
    await sweepAt(0);
    rows.get(id).status = 'ready';
    assert.equal(rows.get(id).build_question.autoFresh, undefined);
    assert.equal((await get(`/api/projects/my?userId=${userId}&ask=1`)).projects[0].autoChoice, undefined);
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, option: 1, round: 1 }, ANDROID_NEW.headers)).status, 409);
});

// ---------------------------------------------------------------- a change of option that does not finish keeps the app that was built
async function autoBuiltReady() {
    const { id, userId } = await asked();
    await sweepAt(31 * 60_000);
    assert.equal((await post(`/api/projects/${id}/build-complete?auto=1`, { status: 'ready', bundle: 'UEsDBA==', userId, secret: sent.at(-1).callbackSecret })).status, 200);
    await settle();
    assert.equal(rows.get(id).status, 'ready');
    return { id, userId };
}
const change = async (id, userId) => {
    const n = sent.length;
    assert.equal((await post(`/api/projects/${id}/answer`, { userId, option: 1, round: 1 }, ANDROID_NEW.headers)).status, 200);
    await until(() => sent.length > n);
    return sent.at(-1);
};

test('a failed rebuild after "Tap to change it" goes back to the ready app, listed, and the option can be changed again', async () => {
    const { id, userId } = await autoBuiltReady();
    const body = await change(id, userId);
    assert.equal(rows.get(id).status, 'building');
    assert.equal((await post(new URL(body.callbackUrl).pathname, { status: 'failed', error: 'boom', userId, secret: body.callbackSecret })).status, 200);
    await settle();
    const row = rows.get(id);
    assert.equal(row.status, 'ready'); assert.equal(row.bundle, 'UEsDBA==', 'the earlier app is kept');
    assert.ok(row.build_question.changeFailedAt); assert.equal(row.build_question.changedAt, undefined);
    assert.equal(row.build_question.answers.at(-1).label, 'Checklist');
    const listed = (await get(`/api/projects/my?userId=${userId}&ask=1`)).projects[0];
    assert.equal(listed.status, 'ready'); assert.equal(listed.autoChoice.label, 'Checklist');
});

test('a change that the worker refuses to take, or answers in words, also keeps the ready app (never deleted)', async () => {
    const a = await autoBuiltReady();
    worker = () => new Response('{}', { status: 503 });
    await change(a.id, a.userId);
    for (let i = 0; i < 300 && rows.get(a.id).status === 'building'; i++) await new Promise((r) => setTimeout(r, 20)); // three dispatch tries
    assert.equal(rows.get(a.id).status, 'ready'); assert.equal(rows.get(a.id).bundle, 'UEsDBA==');
    worker = () => new Response('{}', { status: 202 });
    const b = await autoBuiltReady();
    const body = await change(b.id, b.userId);
    assert.equal((await post(new URL(body.callbackUrl).pathname, { status: 'reply', reply: 'I could not do that.', userId: b.userId, secret: body.callbackSecret })).status, 200);
    await settle();
    assert.ok(rows.has(b.id), 'not deleted'); assert.equal(rows.get(b.id).status, 'ready'); assert.equal(rows.get(b.id).bundle, 'UEsDBA==');
});

test('an ordinary build still fails as before', async () => {
    const { id, g } = await asked();
    const n = sent.length;
    assert.equal((await post(`/api/projects/${id}/answer`, { userId: rows.get(id).creator_id, option: 0, round: 1 }, ANDROID_NEW.headers)).status, 200);
    await until(() => sent.length > n);
    const body = sent.at(-1);
    await post(new URL(body.callbackUrl).pathname, { status: 'failed', error: 'boom', userId: body.userId, secret: body.callbackSecret });
    await settle();
    assert.equal(rows.get(id).status, 'failed');
    void g;
});

// ---------------------------------------------------------------- go ahead with the best default (BEST_DEFAULT_ENABLED)
test('best default off: no build carries bestDefault, and capable clients are still asked', async () => {
    const g = await generate(newUser(), ANDROID_NEW);
    assert.equal(g.body.ask, true); assert.equal('bestDefault' in g.body, false);
});

test('best default on: no client is asked to ask; every build goes ahead and the worker is told to use the best default', async () => {
    process.env.BEST_DEFAULT_ENABLED = 'true';
    const clients = [[ANDROID_NEW, {}], [{ headers: { 'x-platform': 'web' }, caps: { capabilities: ['ask'] } }, {}], [{ headers: {}, caps: { capabilities: ['ask'] } }, { source: 'telegram' }], [ANDROID_OLD, {}]];
    for (const [client, extra] of clients) {
        const g = await generate(newUser(), client, REQUEST, extra);
        assert.equal('ask' in g.body, false, JSON.stringify(client));
        assert.equal(g.body.bestDefault, true);
        assert.equal(new URL(g.body.callbackUrl).search, '', 'no "question waiting" push is asked for');
    }
});

test('best default on: a question already open is built with its first option after 3 minutes (not 30), and that is logged', async () => {
    const { id } = await asked(); // asked while the switch was off
    process.env.BEST_DEFAULT_ENABLED = 'true';
    assert.deepEqual(await sweepAt(2 * 60_000), { built: 0, closed: 0, deferred: 0 }, 'not before 3 minutes');
    const n = sent.length;
    assert.deepEqual(await sweepAt(3 * 60_000 + 5000), { built: 1, closed: 0, deferred: 0 });
    await until(() => sent.length > n);
    assert.equal(sent.at(-1).projectId, id); assert.equal(sent.at(-1).bestDefault, true);
    assert.ok(sent.at(-1).prompt.includes('The person chose: Checklist'), 'the default used is the first option, as before');
    await settle();
    const [auto] = named('question_auto_answered');
    assert.equal(auto.props.option_index, 0); assert.equal(auto.props.best_default, true); assert.ok(auto.props.duration_ms >= 3 * 60_000);
    assert.ok(rows.get(id).build_question.autoAnsweredAt, 'the question and the option chosen stay on the project');
});

test('best default on: a timeout outside 1 to 30 minutes falls back to 3 minutes', async () => {
    const { autoAnswerAfterMs, AUTO_ANSWER_AFTER_MS, BEST_DEFAULT_TIMEOUT_MS } = await import('../../lib/askFlow.js');
    assert.equal(autoAnswerAfterMs({}), AUTO_ANSWER_AFTER_MS);
    assert.equal(autoAnswerAfterMs({ BEST_DEFAULT_ENABLED: 'true' }), BEST_DEFAULT_TIMEOUT_MS);
    assert.equal(autoAnswerAfterMs({ BEST_DEFAULT_ENABLED: 'true', BEST_DEFAULT_TIMEOUT_MS: '120000' }), 120000);
    for (const bad of ['1000', '99999999', 'x']) assert.equal(autoAnswerAfterMs({ BEST_DEFAULT_ENABLED: 'true', BEST_DEFAULT_TIMEOUT_MS: bad }), BEST_DEFAULT_TIMEOUT_MS);
});

test('best default on: the builder\'s assumption is logged (length only) and not shown on its own', async () => {
    process.env.BEST_DEFAULT_ENABLED = 'true';
    const g = await generate(newUser(), { headers: { 'x-platform': 'android' }, caps: { capabilities: ['notes'] } });
    const notes = { changed: 'I took this to mean a checklist. It lists your lights.', unchecked: 'Try it.', next: 'Add rooms.', assumed: 'I took this to mean a checklist.' };
    const url = new URL(g.body.callbackUrl);
    assert.equal((await post(url.pathname + url.search, { status: 'ready', bundle: 'UEsDBA==', notes, userId: g.body.userId, secret: g.body.callbackSecret })).status, 200);
    await settle();
    const [used] = named('best_default_used');
    assert.equal(used.props.assumed, true); assert.equal(used.props.assumption_chars, notes.assumed.length); assert.equal(used.props.build_kind, 'new');
    assert.ok(!JSON.stringify(used).includes('checklist'), 'the sentence itself is not stored in events');
});

test('Telegram and web questions are settled too: built quietly (no push, no "Tap to change it"), or closed when a later build exists', async () => {
    const t = await asked(newUser(), { headers: {}, caps: { capabilities: ['ask'] } });
    rows.get(t.id).source_channel = 'telegram';
    const n = sent.length;
    assert.deepEqual(await sweepAt(31 * 60_000), { built: 1, closed: 0, deferred: 0 });
    await until(() => sent.length > n);
    assert.equal(sent.at(-1).projectId, t.id);
    assert.equal(new URL(sent.at(-1).callbackUrl).search, '?quiet=1', 'no Android push wording for a Telegram question');
    assert.equal(rows.get(t.id).build_question.autoFresh, undefined, 'no "Tap to change it" notice off Android');
    await settle();
    assert.equal(named('question_auto_answered').at(-1).props.source, 'telegram');
    // a web question followed by another build of the same person is closed
    const w = await asked();
    rows.get(w.id).source_channel = 'web';
    await generate(w.userId); // a later build
    assert.deepEqual(await sweepAt(31 * 60_000), { built: 0, closed: 1, deferred: 0 });
    assert.equal(rows.get(w.id).status, 'failed'); assert.equal(rows.get(w.id).error_reason, 'QUESTION_SUPERSEDED');
});

// ---------------------------------------------------------------- stall watch on new builds (CHANGE_STALL_WATCH)
test('stall watch: a new build carries stallWatch only when the switch is on; an auto-answered question build too', async () => {
    const off = await generate(newUser(), ANDROID_NEW);
    assert.equal('stallWatch' in off.body, false);
    process.env.CHANGE_STALL_WATCH = 'on';
    const on = await generate(newUser(), ANDROID_NEW);
    assert.equal(on.body.stallWatch, true);
    delete process.env.CHANGE_STALL_WATCH;
    const { id } = await asked();
    process.env.BEST_DEFAULT_ENABLED = 'true'; process.env.CHANGE_STALL_WATCH = 'on';
    const n = sent.length;
    await sweepAt(3 * 60_000 + 5000);
    await until(() => sent.length > n);
    assert.equal(sent.at(-1).projectId, id); assert.equal(sent.at(-1).stallWatch, true);
    await settle();
});
