import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// Growth signals end to end through the real routes: locale and coarse country at signup, the internal flag, the prompt language
// on each project and event, the activation milestones, old clients, a database without the new columns, and no IP / prompt text.
const USER = '11111111-2222-3333-4444-555555555555';
const PID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const IP = '203.0.113.77';
const PROMPT = 'Quiero una aplicación para llevar las cuentas de mi tienda zanzibar';
let events = [], userWrites = [], projectWrites = [], usersRow = null, growthColumnsMissing = false, readyOthers = [], existingUser = null;
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') {
        if (q.op === 'insert') { events.push(q.payload); return { data: null, error: null }; }
        return { data: null, error: null };
    }
    if (q.table === 'users') {
        if (q.op === 'update') { userWrites.push(q.payload); const bad = growthColumnsMissing && ('locale' in q.payload || 'country' in q.payload || 'is_internal' in q.payload); return { data: null, error: bad ? { code: '42703', message: 'column does not exist' } : null }; }
        if (q.op === 'upsert') return { data: { user_id: q.payload.user_id, email: q.payload.email }, error: null };
        if (q.op === 'insert') return { data: { user_id: q.payload.user_id }, error: null };
        if (q.op === 'select') {
            const cols = q.filters.find((f) => f[0] === 'select')?.[1] || '';
            if (/is_internal/.test(cols) && growthColumnsMissing) return { data: null, error: { code: '42703', message: 'column users.is_internal does not exist' } };
            return { data: /is_internal/.test(cols) ? usersRow : existingUser, error: null };
        }
    }
    if (q.table === 'projects') {
        if (q.op === 'update') { projectWrites.push(q.payload); const bad = growthColumnsMissing && ('prompt_lang' in q.payload || 'locale' in q.payload); return { data: null, error: bad ? { code: '42703', message: 'column does not exist' } : null }; }
        if (q.op === 'insert') return { data: { id: q.payload.id }, error: null };
        if (q.op === 'select' && q.single) return { data: { id: eqOf(q, 'id'), creator_id: USER, initial_prompt: PROMPT, status: 'failed' }, error: null };
        if (q.op === 'select') {
            const ready = q.filters.some((f) => f[0] === 'eq' && f[1] === 'status' && f[2] === 'ready');
            return { data: ready ? readyOthers : [], error: null };
        }
    }
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: projects } = await import('../../routes/projects.routes.js');
const { appEvents, growth } = await import('../../lib/appEventsInstance.js');
const { createAuthRouter } = await import('../../routes/auth.routes.js');
let verified = USER;
const verifyUser = async () => verified;
// Access tokens in this file look like tok-<user id>; the real verifier (lib/verifiedUser.js) asks Supabase Auth, which is stubbed here.
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } });
const bearer = (id) => ({ authorization: `Bearer tok-${id}` });
const EDGE = { COUNTRY_HEADER: 'x-edge-country', EDGE_AUTH_SECRET: ['edge', 'test', 'value', '0123456789abcdef'].join('-') };
const edge = (country) => ({ 'x-edge-auth': EDGE.EDGE_AUTH_SECRET, 'x-edge-country': country });

const realFetch = globalThis.fetch; let srv;
const sse = (...evts) => new Response(evts.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
let worker = () => new Response('{}', { status: 200 });
before(async () => {
    globalThis.fetch = (url, o = {}) => { const u = new URL(String(url)); if (u.hostname === '127.0.0.1') return realFetch(url, o); if (u.hostname === 'worker.test') return Promise.resolve().then(() => worker(u, o)); return Promise.resolve(new Response('{}', { status: 200 })); };
    const app = express(); app.set('trust proxy', true); app.use(express.json());
    app.use('/api/projects', projects); app.use('/api/auth', createAuthRouter({ verifyUser, externalCleanup: async () => ({ failed: [] }) }));
    app.locals.verifyUser = verifyUser;
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => {
    appEvents._resetForTests(); growth._reset();
    events = []; userWrites = []; projectWrites = []; usersRow = null; growthColumnsMissing = false; readyOthers = []; existingUser = null; verified = USER;
    for (const k of ['INTERNAL_ACCOUNT_USER_IDS', 'INTERNAL_ACCOUNT_EMAILS', 'INTERNAL_ACCOUNT_EMAIL_DOMAINS', 'INTERNAL_ACCOUNT_EMAIL_CONTAINS', 'COUNTRY_HEADER', 'EDGE_AUTH_SECRET']) delete process.env[k];
    worker = () => new Response('{}', { status: 200 });
});
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
const call = (m, p, body, headers = {}) => quiet(() => realFetch(`${srv.base}${p}`, { method: m, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 test', ...headers }, body: body && JSON.stringify(body) }));
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 40)); };
const of = (name) => events.filter((e) => e.event === name);
const noPersonalLeak = () => { const all = JSON.stringify([events, userWrites, projectWrites]); for (const bad of [IP, 'zanzibar', 'tienda', 'cuentas', 'x-forwarded']) assert.equal(all.includes(bad), false, `leaked ${bad}`); };

test('signup: locale and UI language from the app, country only behind the edge secret, internal=false, no IP stored', async () => {
    Object.assign(process.env, EDGE);
    const r = await call('POST', '/api/auth/register', { userId: USER, email: 'new.person@example.org', locale: 'pt_BR', uiLanguage: 'pt' }, { ...edge('br'), 'x-forwarded-for': IP, 'accept-language': 'en-US' });
    assert.equal(r.status, 200);
    await until(() => of('signup_completed').length);
    assert.deepEqual(userWrites.find((w) => 'locale' in w), { locale: 'pt-BR', country: 'BR', ui_language: 'pt' });
    assert.deepEqual(of('signup_completed')[0].props, { source: 'web', locale: 'pt-BR', country: 'BR', ui_lang: 'pt', internal: false });
    noPersonalLeak();
});

test('signup: a country header a client sends on its own is ignored, with or without the proxy configured', async () => {
    const forged = { 'cf-ipcountry': 'BR', 'x-vercel-ip-country': 'BR', 'cloudfront-viewer-country': 'BR', 'x-edge-country': 'BR' };
    await call('POST', '/api/auth/register', { userId: USER, email: 'a@example.org', locale: 'en-US', country: 'BR' }, forged);
    await until(() => of('signup_completed').length);
    assert.equal('country' in of('signup_completed')[0].props, false, 'nothing configured');
    assert.ok(!userWrites.some((w) => 'country' in w));
    events = []; userWrites = []; growth._reset();
    Object.assign(process.env, EDGE);
    await call('POST', '/api/auth/register', { userId: USER, email: 'a@example.org', locale: 'en-US', country: 'BR' }, { ...forged, 'x-edge-auth': `${EDGE.EDGE_AUTH_SECRET}X` });
    await until(() => of('signup_completed').length);
    assert.equal('country' in of('signup_completed')[0].props, false, 'wrong secret');
    events = []; userWrites = []; growth._reset();
    await call('POST', '/api/auth/register', { userId: USER, email: 'a@example.org', locale: 'en-US', country: 'BR' }, edge('QQ'));
    await until(() => of('signup_completed').length);
    assert.equal('country' in of('signup_completed')[0].props, false, 'not an assigned code');
});

test('signup from a browser: Accept-Language is the locale when the client sends no field', async () => {
    await call('POST', '/api/auth/register', { userId: USER, email: 'new.person@example.org' }, { 'accept-language': 'ru-RU,ru;q=0.9,en;q=0.5' });
    await until(() => of('signup_completed').length);
    assert.equal(of('signup_completed')[0].props.locale, 'ru-RU');
    assert.equal('country' in of('signup_completed')[0].props, false, 'no proxy, no country');
});

test('a phone\'s locale with Unicode extensions is stored without them', async () => {
    await call('POST', '/api/auth/register', { userId: USER, email: 'a@example.org', locale: 'ar-EG-u-nu-latn' });
    await until(() => of('signup_completed').length);
    assert.equal(of('signup_completed')[0].props.locale, 'ar-EG');
});

test('an old client (no locale field, no Accept-Language, no edge header) registers exactly as before', async () => {
    const r = await call('POST', '/api/auth/register', { userId: USER, email: 'old.client@example.org', displayName: 'Old' }, { 'user-agent': 'okhttp/4.12.0' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).success, true);
    await until(() => of('signup_completed').length);
    assert.deepEqual(of('signup_completed')[0].props, { source: 'android', internal: false });
    assert.equal(userWrites.filter((w) => 'locale' in w || 'country' in w).length, 0, 'nothing to write');
});

test('an invalid locale or UI language is dropped, never stored', async () => {
    await call('POST', '/api/auth/register', { userId: USER, email: 'a@example.org', locale: "en-US'; drop table users;--", uiLanguage: '<b>' });
    await until(() => of('signup_completed').length);
    assert.deepEqual(of('signup_completed')[0].props, { source: 'web', internal: false });
});

test('internal accounts: the env allowlist flags the row and every signup event says internal', async () => {
    process.env.INTERNAL_ACCOUNT_EMAIL_CONTAINS = 'ci-account-marker';
    await call('POST', '/api/auth/register', { userId: USER, email: 'bot.ci-account-marker.7@example.com', locale: 'en-US' });
    await until(() => of('signup_completed').length);
    assert.equal(userWrites.find((w) => 'is_internal' in w).is_internal, true);
    assert.equal(of('signup_completed')[0].props.internal, true);
});

test('a returning user with an empty locale gets it filled once, and a stored one is never overwritten', async () => {
    Object.assign(process.env, EDGE);
    verified = 'ret-1'; existingUser = { user_id: 'ret-1' }; usersRow = { locale: null, country: null, is_internal: false };
    await call('POST', '/api/auth/register', { userId: 'ret-1', locale: 'fr-FR' }, edge('fr'));
    await until(() => userWrites.some((w) => 'locale' in w));
    assert.deepEqual(userWrites.find((w) => 'locale' in w), { locale: 'fr-FR', country: 'FR' });
    userWrites = []; growth._reset(); usersRow = { locale: 'fr-FR', country: 'FR', ui_language: 'fr', is_internal: false };
    await call('POST', '/api/auth/register', { userId: 'ret-1', locale: 'de-DE', uiLanguage: 'de' }, edge('de'));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(userWrites.length, 0);
    assert.equal(of('signup_completed').length, 0, 'a returning sign-in is not a signup');
});

const READY = () => sse({ type: 'result', bundle: 'QUJD', bundleSize: 3, files: [], generationTime: 5 });
const build = (userId, headers = {}, body = {}) => call('POST', '/api/projects/generate', { prompt: PROMPT, userId, stream: true, ...body }, headers).then((r) => r.text());

test('generate (proved caller): the project row and the build events carry prompt language, script, locale, country and origin; the text is not stored', async () => {
    Object.assign(process.env, EDGE);
    usersRow = { locale: null, country: null, is_internal: false };
    worker = READY;
    await build(USER, { ...bearer(USER), ...edge('mx'), 'accept-language': 'es-MX', 'x-forwarded-for': IP });
    await until(() => of('first_project').length && of('build_started').length);
    const w = projectWrites.find((x) => 'prompt_lang' in x);
    assert.deepEqual(w, { locale: 'es-MX', country: 'MX', prompt_lang: 'es', prompt_script: 'latin', growth_origin: 'generate' });
    const started = of('build_started')[0].props;
    assert.equal(started.prompt_lang, 'es'); assert.equal(started.prompt_script, 'latin'); assert.equal(started.locale, 'es-MX'); assert.equal(started.country, 'MX'); assert.equal(started.internal, false);
    assert.equal(of('first_project')[0].props.prompt_lang, 'es');
    assert.equal(of('second_project').length, 0);
    noPersonalLeak();
});

test('generate (caller who did not prove the id, as in report mode): nothing is written onto that person and no milestone is spent, even when the build is ready', async () => {
    usersRow = { locale: null, country: null, is_internal: false };
    process.env.INTERNAL_ACCOUNT_USER_IDS = 'victim-1'; // would flag the row if the write happened
    worker = READY;
    await build('victim-1', { 'accept-language': 'ru-RU' });
    await until(() => of('build_ready').length);
    await new Promise((x) => setTimeout(x, 150));
    assert.deepEqual(userWrites, [], 'the victim\'s row is not touched');
    assert.deepEqual(['first_project', 'second_project', 'first_build_success'].flatMap(of), [], 'none of the victim\'s milestone slots is consumed');
    assert.equal(projectWrites.find((x) => 'prompt_lang' in x).prompt_lang, 'es', 'the project itself is still tagged');
    // a token for a DIFFERENT person is the same as no proof
    events = [];
    await build('victim-1', bearer('someone-else'));
    await until(() => of('build_ready').length);
    await new Promise((x) => setTimeout(x, 150));
    assert.deepEqual(['first_project', 'second_project', 'first_build_success'].flatMap(of), []);
    assert.deepEqual(userWrites, []);
});

test('generate for the Telegram bot: the internal signature counts as proof', async () => {
    const { signInternalAuth, INTERNAL_AUTH_HEADER, internalKey } = await import('../../lib/internalAuth.js');
    usersRow = { locale: null, country: null, is_internal: false };
    worker = READY;
    await build('tg_77', { 'x-app-locale': 'es', [INTERNAL_AUTH_HEADER]: signInternalAuth(internalKey(), 'tg_77') }, { source: 'telegram' });
    await until(() => of('first_project').length);
    assert.equal(of('first_project').length, 1);
    assert.ok(userWrites.some((w) => w.locale === 'es'));
});

test('save: only the caller who proved the id (their own token) writes onto that person; a body id alone does not', async () => {
    usersRow = { locale: null, country: null, is_internal: false };
    worker = READY;
    const save = (creatorId, headers) => call('POST', '/api/projects/save', { title: 'Tienda', bundle: 'QUJD', creatorId, initialPrompt: PROMPT }, { 'accept-language': 'ru-RU', ...headers });
    // no proof: the id is only named in the body
    assert.equal((await save('victim-1', {})).status, 200);
    await new Promise((x) => setTimeout(x, 150));
    assert.deepEqual(userWrites.filter((w) => 'locale' in w), [], 'save: an unproved body id gets nothing written onto that person');
    // someone else's token is not proof either
    await save('victim-1', bearer('someone-else'));
    await new Promise((x) => setTimeout(x, 150));
    assert.deepEqual(userWrites.filter((w) => 'locale' in w), []);
    // the caller's own token is
    assert.equal((await save(USER, bearer(USER))).status, 200);
    await until(() => userWrites.some((w) => 'locale' in w));
    assert.ok(userWrites.some((w) => w.locale === 'ru-RU'), 'save: a proved caller gets their locale recorded');
});

test('milestones come at READY: no earlier ready build -> first; one earlier -> second; a build that failed earns none', async () => {
    worker = READY;
    readyOthers = [];
    await build(USER, bearer(USER));
    await until(() => of('first_project').length);
    assert.deepEqual([of('first_project').length, of('first_build_success').length, of('second_project').length], [1, 1, 0]);
    events = [];
    readyOthers = [{ created_at: new Date(Date.now() - 86_400_000).toISOString() }]; // an earlier ready build from yesterday
    await build(USER, bearer(USER));
    await until(() => of('second_project').length);
    assert.deepEqual([of('first_project').length, of('first_build_success').length, of('second_project').length], [0, 0, 1]);
    events = [];
    worker = () => sse({ type: 'error', error: 'could not build' });
    readyOthers = [];
    await build(USER, bearer(USER));
    await until(() => of('build_failed').length);
    await new Promise((x) => setTimeout(x, 100));
    assert.deepEqual(['first_project', 'second_project', 'first_build_success'].flatMap(of), [], 'a failed first attempt is not a project that counts');
});

test('two builds finishing together (the 2-project race): each sees the other, both send, so the first project is never lost', async () => {
    worker = READY;
    readyOthers = [{ created_at: new Date(Date.now() - 20_000).toISOString() }]; // the twin finished 20 seconds ago
    await build(USER, bearer(USER));
    await until(() => of('first_project').length);
    assert.deepEqual([of('first_project').length, of('second_project').length, of('first_build_success').length], [1, 1, 1]);
});

test('build_failed carries the prompt language too', async () => {
    worker = () => sse({ type: 'error', error: 'could not build' });
    await (await call('POST', '/api/projects/generate', { prompt: 'Сделай приложение для учёта расходов', userId: USER, stream: true })).text();
    await until(() => of('build_failed').length);
    assert.equal(of('build_failed')[0].props.prompt_lang, 'ru');
    assert.equal(of('build_failed')[0].props.prompt_script, 'cyrillic');
});

test('a database without the growth columns: signup and build still work and nothing throws', async () => {
    growthColumnsMissing = true;
    const a = await call('POST', '/api/auth/register', { userId: USER, email: 'a@example.org', locale: 'de-DE' });
    assert.equal(a.status, 200);
    const b = await call('POST', '/api/projects/generate', { prompt: PROMPT, userId: USER }, bearer(USER));
    assert.equal(b.status, 200); await b.text();
    await until(() => of('build_started').length);
    assert.equal(of('build_started').length, 1);
});

test('the Telegram bot passes its chat language as the locale (loopback header)', async () => {
    const { createLoopbackBuilds } = await import('../../lib/telegram/pipeline.js');
    let seen;
    const builds = createLoopbackBuilds({ baseUrl: 'http://x.test', secret: () => '', fetchImpl: async (url, o) => { seen = o.headers; return new Response('data: {"type":"queued","projectId":"p1"}\n\n', { status: 200 }); } });
    const r = await builds.start({ prompt: 'hola', userId: 'tg_1', userName: 'n', lang: 'es' });
    assert.equal(r.ok, true);
    assert.equal(seen['x-app-locale'], 'es');
});
