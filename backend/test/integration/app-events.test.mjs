import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1'; // the recorder is off under NODE_ENV=test unless a test opts in
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// End to end through the real routes: every usage event that reaches the app_events table, with hostile content in every
// request field, must hold only ids and allow-listed codes. Nothing of the prompt, tweak text, email or worker message.
const SECRET = 'Build a diary app for secretuser@example.com codeword zanzibar';
const USER = '11111111-2222-3333-4444-555555555555';
const PID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let projectWrites = [], columnMissing = false;
let events = [], tableMissing = false, surveyRows = 0, otherReady = false, projectOwner = USER, usersRow = null;
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') {
        if (tableMissing) return { data: null, error: { code: '42P01', message: 'relation "app_events" does not exist' } };
        if (q.op === 'insert') {
            if (q.payload.event === 'first_build_survey') { if (surveyRows > 0) return { data: null, error: { code: '23505' } }; surveyRows++; }
            events.push(q.payload); return { data: null, error: null };
        }
        if (q.op === 'delete') { events.push({ deleted_for: eqOf(q, 'user_id') }); return { data: null, error: null }; }
        if (q.op === 'select') return { data: null, error: null, count: surveyRows };
    }
    if (q.table === 'projects' && q.op === 'update') { projectWrites.push(q.payload); return { data: null, error: columnMissing ? { code: '42703', message: 'column source_channel does not exist' } : null }; }
    if (q.table === 'users' && q.op === 'select') return { data: usersRow, error: null };
    if (q.table === 'users' && q.op === 'upsert') return { data: { user_id: q.payload.user_id }, error: null };
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: q.payload.id }, error: null };
    if (q.table === 'projects' && q.op === 'select' && q.single) {
        const id = eqOf(q, 'id');
        if (q.maybe) return id === PID && eqOf(q, 'creator_id') === projectOwner ? { data: { id: PID }, error: null } : { data: null, error: null };
        return { data: { id: PID, creator_id: projectOwner, bundle: 'QUJD', github_repo: 'repo-1', preview_url: null, initial_prompt: SECRET, status: 'failed' }, error: null };
    }
    if (q.table === 'projects' && q.op === 'select' && q.filters.some((f) => f[0] === 'in' && f[1] === 'published_url')) return { data: [], error: null }; // publish: no other project shows the address
    if (q.table === 'projects' && q.op === 'select') return { data: otherReady ? [{ id: 'other' }] : (q.filters.some((f) => f[0] === 'in') ? [{ id: PID, creator_id: USER, created_at: new Date(Date.now() - 30 * 60_000).toISOString() }] : []), error: null };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: projects } = await import('../../routes/projects.routes.js');
const { appEvents, growth } = await import('../../lib/appEventsInstance.js');
const { createAuthRouter } = await import('../../routes/auth.routes.js');
const { createEventsRouter } = await import('../../routes/events.routes.js');
const { default: deploy } = await import('../../routes/deploy.routes.js');
let verified = USER;
const verifyUser = async () => verified;

const realFetch = globalThis.fetch; let worker, srv;
const sse = (...evts) => new Response(evts.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
before(async () => {
    globalThis.fetch = (url, o = {}) => { const u = new URL(String(url)); if (u.hostname === '127.0.0.1') return realFetch(url, o); if (u.hostname === 'worker.test') return Promise.resolve().then(() => worker(u, o)); return Promise.resolve(new Response('{}', { status: 200 })); };
    const app = express(); app.set('trust proxy', true); app.use(express.json());
    app.use('/api/projects', projects); app.use('/api/auth', createAuthRouter({ verifyUser, externalCleanup: async () => ({ failed: [] }) })); app.use('/api/events', createEventsRouter({ verifyUser })); app.use('/api/deploy', deploy);
    app.locals.verifyUser = verifyUser;
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { appEvents._resetForTests(); growth._reset(); events = []; projectWrites = []; columnMissing = false; tableMissing = false; surveyRows = 0; otherReady = false; projectOwner = USER; usersRow = null; verified = USER; worker = () => new Response('{}', { status: 200 }); });
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
// Each call comes from its own address (the per-address baseline for callers who prove nothing is not what these tests are about).
let ipSeq = 0;
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad token' } });
const call = (m, p, body, headers = {}) => quiet(() => realFetch(`${srv.base}${p}`, { method: m, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 test', 'x-forwarded-for': `10.5.${(++ipSeq >> 8) & 255}.${ipSeq & 255}`, ...headers }, body: body && JSON.stringify(body) }));
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 30)); };
// the guard's own would-block / refusal rows (props.route) are asserted in cost-guard.test.mjs
const isGuard = (e) => e.event === 'rate_limited' && e.props && e.props.route;
const names = () => events.filter((e) => e.event && !isGuard(e)).map((e) => e.event);
const of = (name) => events.filter((e) => e.event === name && !(name === 'rate_limited' && isGuard(e)));
const nothingPrivate = () => { const all = JSON.stringify(events); for (const bad of ['secretuser', 'zanzibar', 'diary', 'example.com', 'Build a']) assert.equal(all.includes(bad), false, `an event leaked ${bad}`); for (const e of events.filter((x) => x.event)) { assert.deepEqual(Object.keys(e).sort(), ['anon_id', 'event', 'props', 'user_id']); } };

test('generate (web stream) -> build_started then build_ready with a duration; no prompt text anywhere', async () => {
    worker = () => sse({ type: 'result', bundle: 'QUJD', bundleSize: 3, files: [], generationTime: 5 });
    const r = await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER, stream: true, userName: 'Jane secretuser@example.com' }); await r.text();
    await until(() => of('build_ready').length && of('push_result').length);
    assert.deepEqual(names().sort(), ['build_ready', 'build_started', 'first_build_completed', 'push_failed', 'push_result']);
    assert.deepEqual(of('push_failed')[0].props, { push_kind: 'build_ready', push_fail_reason: 'no_token' });
    assert.deepEqual(of('first_build_completed')[0], { user_id: USER, anon_id: null, event: 'first_build_completed', props: { build_kind: 'new', source: 'web' } }); // first_build_completed is not identity-gated; the growth milestones are, so none is spent here (no token)
    assert.deepEqual(of('push_result')[0].props, { push_kind: 'build_ready', push_outcome: 'no_token' });
    assert.deepEqual(of('build_started')[0], { user_id: USER, anon_id: null, event: 'build_started', props: { source: 'web', build_kind: 'new', prompt_length_bucket: '40_99', plan_step_skipped: true, prompt_lang: 'und', prompt_script: 'latin' } }); // growth props: the language and script of the prompt, never its text ('und': two English words and a stray 'com' are not enough)
    const ready = of('build_ready')[0]; assert.equal(ready.user_id, USER); assert.equal(ready.props.source, 'web'); assert.ok(ready.props.duration_ms >= 0 && ready.props.duration_ms < 10_000);
    nothingPrivate();
});

test('new builds record their channel: chat bots name it, the app sends x-platform, web falls back to the user agent', async () => {
    const channels = [];
    for (const [body, headers] of [[{ source: 'telegram' }, {}], [{}, { 'x-platform': 'android', 'user-agent': 'okhttp/4.12' }], [{}, {}]]) {
        projectWrites = [];
        await (await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER, ...body }, headers)).text();
        await until(() => projectWrites.some((w) => 'source_channel' in w));
        channels.push([projectWrites.find((w) => 'source_channel' in w).source_channel, of('build_started').at(-1).props.source]);
    }
    assert.deepEqual(channels, [['telegram', 'telegram'], ['android', 'android'], ['web', 'web']]);
});

test('a database without the source_channel column does not affect the build', async () => {
    columnMissing = true;
    const r = await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER, source: 'telegram' }); await r.text();
    await until(() => of('build_started').length);
    assert.equal(r.status, 200); assert.deepEqual(names(), ['build_started']);
});

test('plan_step_skipped is false when the person asked for a plan first', async () => {
    process.env.ANTHROPIC_API_KEY = 'x'; const saved = globalThis.fetch;
    await call('POST', '/api/projects/plan', { prompt: 'a diary app', userId: USER });
    worker = () => new Response('{}', { status: 200 });
    await (await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER })).text(); await until(() => of('build_started').length);
    assert.equal(of('build_started')[0].props.plan_step_skipped, false); delete process.env.ANTHROPIC_API_KEY; globalThis.fetch = saved;
});

test('generate: worker error / no result -> build_failed with the class code only', async () => {
    worker = () => sse({ type: 'error', error: `could not build "${SECRET}" see https://x.test/a` });
    await (await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER, stream: true })).text(); await until(() => of('build_failed').length && of('push_result').length);
    assert.deepEqual(names().filter((n) => n !== 'push_result' && n !== 'push_failed'), ['build_started', 'build_failed']);
    assert.equal(of('push_result')[0].props.push_kind, 'build_failed');
    assert.equal(of('build_failed')[0].props.error_code, 'WORKER_ERROR'); assert.equal(of('build_failed')[0].user_id, USER); assert.ok(of('build_failed')[0].props.duration_ms >= 0);
    nothingPrivate();
    events = []; worker = () => new Response('boom', { status: 500 });
    await (await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER })).text(); await until(() => of('build_failed').length);
    assert.equal(of('build_failed')[0].props.error_code, 'DISPATCH_ERROR'); assert.equal(of('build_failed')[0].props.status, 500); nothingPrivate();
});

test('generate: busy worker (429) -> rate_limited worker_busy; quota exhausted -> worker_quota', async () => {
    worker = () => new Response(JSON.stringify({ error: 'busy' }), { status: 429, headers: { 'content-type': 'application/json' } });
    await (await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER })).text(); await until(() => of('rate_limited').length);
    assert.deepEqual(of('rate_limited')[0].props, { cap: 'worker_busy', status: 429, source: 'web' });
    events = []; worker = () => new Response(JSON.stringify({ error: 'q', quotaExhausted: true }), { status: 429, headers: { 'content-type': 'application/json' } });
    await (await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER, stream: true })).text(); await until(() => of('rate_limited').length);
    assert.equal(of('rate_limited')[0].props.cap, 'worker_quota'); nothingPrivate();
});

test('generate: the hourly cap -> rate_limited hourly_generation with the 429', async () => {
    worker = () => new Response('{}', { status: 200 });
    const u = 'hourly-user-1';
    for (let i = 0; i < 32; i++) await (await call('POST', '/api/projects/generate', { prompt: 'x'.repeat(20), userId: u }, { authorization: `Bearer tok-${u}` })).text();   // a signed-in person: the cap follows the person
    await until(() => of('rate_limited').length);
    assert.ok(of('rate_limited').length >= 1); assert.equal(of('rate_limited')[0].props.cap, 'hourly_generation'); assert.equal(of('rate_limited')[0].user_id, u);
    // and the guard's own persisted refusal names the route and the cause
    assert.ok(events.some((e) => isGuard(e) && e.props.cap === 'user_hourly' && e.props.route === 'generate' && e.props.mode === 'enforce'));
});

test('build-complete callback (Android async path): ready and failed are recorded for the project owner', async () => {
    const cb = (body) => call('POST', `/api/projects/${PID}/build-complete`, { secret: 'test-worker-secret', ...body });
    await cb({ status: 'ready', bundle: 'QUJD' }); await until(() => of('build_ready').length);
    assert.equal(of('build_ready')[0].user_id, USER); assert.ok(of('build_ready')[0].props.duration_ms >= 29 * 60_000, 'duration from the project row');
    events = []; await cb({ status: 'failed', error: `Claude exited for ${SECRET}` }); await until(() => of('build_failed').length);
    assert.equal(of('build_failed')[0].props.error_code, 'WORKER_ERROR'); nothingPrivate();
    events = []; assert.equal((await call('POST', `/api/projects/${PID}/build-complete`, { secret: 'wrong', status: 'failed' })).status, 401); await until(() => false); assert.equal(events.length, 0);
});

test('retry -> build_started (retry kind) and the failure afterwards', async () => {
    worker = () => new Response('nope', { status: 500 });
    await call('POST', `/api/projects/${PID}/retry`, { userId: USER }); await until(() => of('build_failed').length);
    assert.equal(of('build_started')[0].props.build_kind, 'retry'); assert.equal(of('build_failed')[0].props.error_code, 'RETRY_EXHAUSTED'); assert.equal(of('build_failed')[0].props.build_kind, 'retry'); nothingPrivate();
});

test('tweak: started then ready / failed, with duration and codes only', async () => {
    worker = (u) => (u.pathname === '/tweak' ? sse({ type: 'result', bundle: 'QUJD', commitSha: 'abc' }) : new Response('{"repoName":"repo-1"}', { status: 200 }));
    await (await call('POST', `/api/projects/${PID}/tweak`, { userId: USER, tweakDescription: SECRET })).text(); await until(() => of('tweak_ready').length);
    await until(() => of('tweak_timing').length); assert.deepEqual(names(), ['tweak_started', 'tweak_submitted', 'tweak_ready', 'tweak_timing']); assert.ok(Object.entries(of('tweak_timing')[0].props).every(([k, v]) => k === 'source' || typeof v === 'number' || typeof v === 'boolean')); assert.deepEqual(of('tweak_submitted')[0].props, { source: 'web', via: 'typed', fix_request: false }); assert.equal(of('tweak_started')[0].props.prompt_length_bucket, '40_99'); assert.ok(of('tweak_ready')[0].props.duration_ms >= 0); nothingPrivate();
    events = []; worker = (u) => (u.pathname === '/tweak' ? sse({ type: 'error', error: SECRET }) : new Response('{}', { status: 200 }));
    await (await call('POST', `/api/projects/${PID}/tweak`, { userId: USER, tweakDescription: SECRET })).text(); await until(() => of('tweak_failed').length);
    assert.deepEqual(names(), ['tweak_started', 'tweak_submitted', 'tweak_failed']); assert.equal(of('tweak_failed')[0].props.error_code, 'WORKER_ERROR'); nothingPrivate();
    events = []; worker = (u) => (u.pathname === '/tweak' ? new Response('{"error":"x"}', { status: 500 }) : new Response('{}', { status: 200 }));
    await (await call('POST', `/api/projects/${PID}/tweak`, { userId: USER, tweakDescription: SECRET })).text(); await until(() => of('tweak_failed').length);
    assert.deepEqual(of('tweak_failed')[0].props.error_code, 'WORKER_HTTP'); assert.equal(of('tweak_failed')[0].props.status, 500); assert.equal(of('tweak_failed').length, 1);
});

test('project delete, unpublish and publish are recorded; the project id and name are not', async () => {
    const dr = await call('DELETE', `/api/projects/${PID}`, { userId: USER }); assert.equal(dr.status, 200); await until(() => of('project_deleted').length);
    assert.deepEqual(of('project_deleted')[0], { user_id: USER, anon_id: null, event: 'project_deleted', props: { source: 'web' } });
    events = []; await call('DELETE', `/api/deploy/${PID}/deploy`, { userId: USER }); await until(() => of('unpublish').length);
    assert.equal(of('unpublish').length, 1); assert.deepEqual(of('unpublish')[0].props, { source: 'web' });
    events = []; worker = () => new Response('{"bundle":"QUJD"}', { status: 200 });
    const r = await call('POST', `/api/deploy/${PID}/deploy`, { userId: USER, subdomain: 'my-diary-secretuser' }); assert.equal(r.status, 200); await until(() => of('publish').length);
    assert.equal(of('publish').length, 1); assert.deepEqual(of('publish')[0].props, { source: 'web' }); nothingPrivate(); assert.ok(!JSON.stringify(events).includes('my-diary'));
    events = []; const r2 = await call('POST', `/api/deploy/${PID}/deploy`, { userId: USER, subdomain: 'my-diary-two', via: 'next_step' }); assert.equal(r2.status, 200); await until(() => of('publish').length);
    assert.deepEqual(of('publish')[0].props, { source: 'web', via: 'next_step' });
    events = []; await call('POST', `/api/deploy/${PID}/deploy`, { userId: USER, subdomain: 'my-diary-three', via: SECRET }); await until(() => of('publish').length);
    assert.deepEqual(of('publish')[0].props, { source: 'web' }, 'free text in via is dropped');
});

test('register: signup_completed for a new account, login (throttled) for a returning one', async () => {
    const body = { userId: USER, email: 'secretuser@example.com', displayName: 'Secret User' };
    await call('POST', '/api/auth/register', body); await until(() => of('signup_completed').length);
    assert.deepEqual(of('signup_completed')[0], { user_id: USER, anon_id: null, event: 'signup_completed', props: { source: 'web', internal: false } }); nothingPrivate();
    events = []; usersRow = { user_id: 'login-user-1' }; verified = 'login-user-1';
    await call('POST', '/api/auth/register', { ...body, userId: 'login-user-1' }); await call('POST', '/api/auth/register', { ...body, userId: 'login-user-1' }); await until(() => of('login').length);
    assert.equal(of('login').length, 1, 'one login per half hour'); assert.equal(of('signup_completed').length, 0); nothingPrivate();
});

test('account deletion removes the events of that user and records account_deleted without the user id', async () => {
    const r = await call('DELETE', '/api/auth/account', { userId: USER }); assert.equal(r.status, 200); await until(() => of('account_deleted').length);
    assert.ok(events.some((e) => e.deleted_for === USER), 'events of the user are deleted');
    assert.deepEqual(of('account_deleted')[0], { user_id: null, anon_id: null, event: 'account_deleted', props: { source: 'web' } });
    events = []; tableMissing = true; assert.equal((await call('DELETE', '/api/auth/account', { userId: USER })).status, 200, 'a missing table never blocks deleting an account');
});

test('a missing app_events table never changes what a request returns', async () => {
    tableMissing = true; worker = () => new Response('{}', { status: 200 });
    const a = await call('POST', '/api/projects/generate', { prompt: SECRET, userId: USER }); assert.equal(a.status, 200); await a.text();
    const b = await call('POST', '/api/auth/register', { userId: USER, email: 'x@y.co' }); assert.equal(b.status, 200);
    const c = await call('DELETE', `/api/projects/${PID}`, { userId: USER }); assert.equal(c.status, 200);
});

test('survey: eligibility needs a token, an own project and no other ready build; the answer is a fixed choice and is stored once', async () => {
    const get = (qs = `?projectId=${PID}`) => call('GET', `/api/events/first-build-survey${qs}`);
    verified = null; assert.equal((await get()).status, 401); assert.equal((await call('POST', '/api/events/first-build-survey', { choice: 'learning' })).status, 401);
    verified = USER;
    assert.deepEqual(await (await get()).json(), { eligible: true });
    assert.deepEqual(await (await get('?projectId=nope')).json(), { eligible: false });
    projectOwner = 'someone-else'; assert.deepEqual(await (await get()).json(), { eligible: false }); projectOwner = USER;
    otherReady = true; assert.deepEqual(await (await get()).json(), { eligible: false }); otherReady = false;
    for (const bad of [{}, { choice: 'I wanted a diary for me@x.co' }, { choice: 5 }, { choice: 'constructor' }, { choice: ['learning'] }]) assert.equal((await call('POST', '/api/events/first-build-survey', bad)).status, 400);
    const ok = await call('POST', '/api/events/first-build-survey', { choice: 'learning', text: SECRET, email: 'a@b.co' });
    assert.deepEqual(await ok.json(), { success: true, recorded: true });
    assert.deepEqual(of('first_build_survey')[0], { user_id: USER, anon_id: null, event: 'first_build_survey', props: { choice: 'learning', source: 'web' } }); nothingPrivate();
    assert.deepEqual(await (await call('POST', '/api/events/first-build-survey', { choice: 'game_or_fun' })).json(), { success: true, recorded: false });
    assert.equal(of('first_build_survey').length, 1);
    assert.deepEqual(await (await get()).json(), { eligible: false }, 'never asked twice');
    surveyRows = 0; tableMissing = true; assert.deepEqual(await (await get()).json(), { eligible: false }, 'not asked when the answer could not be stored');
    assert.equal((await call('POST', '/api/events/first-build-survey', { choice: 'dismissed' })).status, 503);
});

test('push-open: a signed-in app records a tapped notification; signed-out callers and unknown kinds record nothing', async () => {
    const post = (body, headers = { 'user-agent': 'okhttp/4.12.0' }) => call('POST', '/api/events/push-open', body, headers);
    verified = null;
    assert.equal((await call('POST', '/api/events/push-open', { kind: 'build_ready' })).status, 401);
    assert.equal(of('push_opened').length, 0);
    verified = USER;
    for (const body of [{ kind: SECRET }, {}, { kind: 'promo' }]) assert.equal((await post(body)).status, 400);
    assert.equal((await post({ kind: 'build_ready', projectId: PID, title: SECRET })).status, 200);
    await until(() => of('push_opened').length);
    assert.deepEqual(of('push_opened'), [{ user_id: USER, anon_id: null, event: 'push_opened', props: { push_kind: 'build_ready', source: 'android' } }]);
    nothingPrivate();
});

test('screen events: a signed-in app records the Apps / Browse / Account tabs and a Browse app open; names and version only', async () => {
    const post = (body, headers = { 'user-agent': 'okhttp/4.12.0' }) => call('POST', '/api/events/screen', body, headers);
    verified = null;
    assert.equal((await call('POST', '/api/events/screen', { screen: 'browse' })).status, 401);
    verified = USER;
    for (const body of [{ screen: SECRET }, {}, { screen: 'create' }, { screen: 'toString' }, { screen: { $ne: 1 } }]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
    for (const [screen, event] of [['apps', 'apps_tab_opened'], ['browse', 'browse_opened'], ['browse_app', 'browse_app_opened'], ['account', 'account_opened']]) {
        const r = await post({ screen, appVersion: '2.8.11', projectId: PID, title: SECRET });
        assert.equal(r.status, 200);
        await until(() => of(event).length);
        assert.deepEqual(of(event)[0], { user_id: USER, anon_id: null, event, props: { source: 'android', app_version: '2.8.11' } });
    }
    assert.equal((await post({ screen: 'browse', appVersion: 'v1 beta' })).status, 200);
    await until(() => of('browse_opened').length > 1);
    assert.deepEqual(of('browse_opened')[1].props, { source: 'android' }, 'a bad version is dropped');
    nothingPrivate();
});

test('screen events: preview loaded / failed (closed fail kind) and Account outcomes (closed action list); nothing else kept', async () => {
    const post = (body, headers = { 'user-agent': 'okhttp/4.12.0' }) => call('POST', '/api/events/screen', body, headers);
    verified = USER;
    assert.equal((await post({ screen: 'preview_loaded', appVersion: '2.8.13', url: SECRET })).status, 200);
    await until(() => of('preview_loaded').length);
    assert.deepEqual(of('preview_loaded')[0].props, { source: 'android', app_version: '2.8.13' });
    assert.equal((await post({ screen: 'preview_load_failed', appVersion: '2.8.13', failKind: 'network', error: SECRET })).status, 200);
    assert.equal((await post({ screen: 'preview_load_failed', appVersion: '2.8.13', failKind: SECRET })).status, 200);
    await until(() => of('preview_load_failed').length > 1);
    assert.deepEqual(of('preview_load_failed').map((r) => r.props), [{ source: 'android', app_version: '2.8.13', fail_kind: 'network' }, { source: 'android', app_version: '2.8.13' }]);
    for (const body of [{ screen: 'account_action' }, { screen: 'account_action', action: SECRET }, { screen: 'account_action', action: 'toString' }]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
    assert.equal((await post({ screen: 'account_action', action: 'sign_out', appVersion: '2.8.13' })).status, 200);
    await until(() => of('account_action_done').length);
    assert.deepEqual(of('account_action_done')[0].props, { source: 'android', app_version: '2.8.13', account_action: 'sign_out' });
    assert.equal((await post({ screen: 'account_delete_failed', appVersion: '2.8.13' })).status, 200);
    await until(() => of('account_delete_failed').length);
    assert.deepEqual(of('account_delete_failed')[0].props, { source: 'android', app_version: '2.8.13' });
    nothingPrivate();
});

test('promo events: a signed-in app records impression / tap / dismiss with only surface, lang and source', async () => {
    const post = (body, headers = { 'user-agent': 'okhttp/4.12.0' }) => call('POST', '/api/events/promo', body, headers);
    for (const [action, event] of [['impression', 'promo_impression'], ['tap', 'promo_tap'], ['dismiss', 'promo_dismiss']]) {
        const r = await post({ action, surface: 'banner', lang: 'de', text: SECRET, prompt: SECRET });
        assert.equal(r.status, 200); assert.deepEqual(await r.json(), { success: true });
        await until(() => of(event).length);
        assert.deepEqual(of(event)[0], { user_id: USER, anon_id: null, event, props: { surface: 'banner', lang: 'de', source: 'android' } });
    }
    nothingPrivate();
    events = [];
    assert.equal((await post({ action: 'tap', surface: 'post_build', lang: 'xx1' })).status, 200);
    await until(() => of('promo_tap').length);
    assert.deepEqual(of('promo_tap')[0].props, { surface: 'post_build', source: 'android' }, 'a bad lang is dropped, not stored');
});

test('promo events: signed-out callers, unknown actions or surfaces and the web surfaces record nothing', async () => {
    verified = null;
    assert.equal((await call('POST', '/api/events/promo', { action: 'tap', surface: 'banner' })).status, 401);
    verified = USER;
    for (const body of [{ action: 'click', surface: 'banner' }, { action: 'tap', surface: 'sidebar' }, { action: 'tap', surface: 'web_home' }, { action: 'tap' }, {}, { action: 'tap', surface: { $ne: 1 } }]) {
        assert.equal((await call('POST', '/api/events/promo', body)).status, 400, JSON.stringify(body));
    }
    await until(() => false);
    assert.equal(events.length, 0);
});

test('promo events: one person is limited per minute, and a missing table never errors the caller', async () => {
    const codes = []; verified = 'limit-user';
    for (let i = 0; i < 32; i++) codes.push((await call('POST', '/api/events/promo', { action: 'impression', surface: 'create_card' })).status);
    assert.equal(codes.filter((c) => c === 200).length, 30); assert.equal(codes.at(-1), 429);
    verified = 'another-user'; tableMissing = true;
    assert.equal((await call('POST', '/api/events/promo', { action: 'tap', surface: 'account_row' })).status, 200);
});

test('next-step events: a signed-in app records publish/tweak prompts shown and tapped with only via, category, slot and source', async () => {
    const post = (body, headers = { 'user-agent': 'okhttp/4.12.0' }) => call('POST', '/api/events/next-step', body, headers);
    verified = null;
    assert.equal((await call('POST', '/api/events/next-step', { action: 'publish_shown' })).status, 401);
    verified = USER;
    for (const [action, event] of [['publish_shown', 'publish_prompt_shown'], ['publish_tapped', 'publish_prompt_tapped'], ['tweak_shown', 'tweak_prompt_shown'], ['tweak_tapped', 'tweak_prompt_tapped']]) {
        const r = await post({ action, via: 'reminder', category: 'games', slot: 2, text: SECRET, prompt: SECRET });
        assert.equal(r.status, 200); await until(() => of(event).length);
        assert.deepEqual(of(event)[0], { user_id: USER, anon_id: null, event, props: { via: 'reminder', category: 'games', slot: 2, source: 'android' } });
    }
    nothingPrivate();
    events = [];
    assert.equal((await post({ action: 'tweak_tapped', via: SECRET, category: 'diary', slot: 99 })).status, 200);
    await until(() => of('tweak_prompt_tapped').length);
    assert.deepEqual(of('tweak_prompt_tapped')[0].props, { via: 'next_step', source: 'android' }, 'bad values are dropped; via defaults to next_step');
    for (const body of [{ action: 'click' }, { action: 'constructor' }, { action: '__proto__' }, {}, { action: ['publish_shown'] }]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
});

test('next-step chips: shown and tapped keep only the closed idea id, slot, count, via and source', async () => {
    const post = (body) => call('POST', '/api/events/next-step', body, { 'user-agent': 'okhttp/4.12.0' });
    verified = USER; events = [];
    assert.equal((await post({ action: 'suggest_shown', via: 'next_step_chip', count: 3, text: SECRET })).status, 200);
    assert.equal((await post({ action: 'suggest_tapped', via: 'next_step_chip', slot: 1, idea: 'dark_mode', prompt: SECRET })).status, 200);
    await until(() => of('next_step_tapped').length && of('next_steps_shown').length);
    assert.deepEqual(of('next_steps_shown')[0].props, { via: 'next_step_chip', count: 3, source: 'android' });
    assert.deepEqual(of('next_step_tapped')[0].props, { via: 'next_step_chip', slot: 1, idea: 'dark_mode', source: 'android' });
    nothingPrivate();
    events = [];
    assert.equal((await post({ action: 'suggest_tapped', idea: 'Add a dark mode <b>', count: 99 })).status, 200);
    await until(() => of('next_step_tapped').length);
    assert.deepEqual(of('next_step_tapped')[0].props, { via: 'next_step', source: 'android' }, 'free text and out-of-range values are dropped');
});
