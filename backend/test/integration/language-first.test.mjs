import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1'; // the recorder is off under NODE_ENV=test unless a test opts in
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// The language-first routes end to end: POST /api/events/chip and the tags on a new build, with LANGUAGE_FIRST_ENABLED unset (nothing
// may change, the chip route does not exist) and set to "true".
const SECRET = 'Build a diary app for secretuser@example.com codeword zanzibar';
const USER = '11111111-2222-3333-4444-555555555555';
let events = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events' && q.op === 'insert') { events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: q.payload.id }, error: null };
    if (q.table === 'users' && q.op === 'upsert') return { data: { user_id: q.payload.user_id }, error: null };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: projects } = await import('../../routes/projects.routes.js');
const { appEvents } = await import('../../lib/appEventsInstance.js');
const { createEventsRouter } = await import('../../routes/events.routes.js');
let verified = USER;
const verifyUser = async () => verified;

const realFetch = globalThis.fetch; let srv;
before(async () => {
    globalThis.fetch = (url, o = {}) => { const u = new URL(String(url)); if (u.hostname === '127.0.0.1') return realFetch(url, o); return Promise.resolve(new Response('{}', { status: 200 })); };
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '5mb' }));
    app.use('/api/projects', projects); app.use('/api/events', createEventsRouter({ verifyUser }));
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { delete process.env.LANGUAGE_FIRST_ENABLED; globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { appEvents._resetForTests(); events = []; verified = USER; delete process.env.LANGUAGE_FIRST_ENABLED; });
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
let ipSeq = 0;
const call = (m, p, body, headers = {}) => quiet(() => realFetch(`${srv.base}${p}`, { method: m, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 test', 'x-forwarded-for': `10.6.${(++ipSeq >> 8) & 255}.${ipSeq & 255}`, ...headers }, body: body && JSON.stringify(body) }));
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 40)); };
// the cost guard writes its own would-block rows (rate_limited with props.route); they are asserted in cost-guard.test.mjs
const mine = () => events.filter((e) => !(e.event === 'rate_limited' && e.props && e.props.route));
const of = (name) => events.filter((e) => e.event === name);
const build = async (body, headers) => { await (await call('POST', '/api/projects/generate', { userId: USER, ...body }, headers)).text(); await until(() => of('build_started').length); };

test('flag OFF: POST /api/events/chip does not exist (404, same as an unknown path), nothing is stored', async () => {
    const r = await call('POST', '/api/events/chip', { chipId: 'ar_booking', lang: 'ar' }, { authorization: `Bearer tok-${USER}` });
    const unknown = await call('POST', '/api/events/no-such-route', { chipId: 'ar_booking' });
    assert.equal(r.status, 404); assert.equal(unknown.status, 404);
    assert.equal(r.headers.get('content-type'), unknown.headers.get('content-type'));
    assert.equal(await r.text(), (await unknown.text()).replace('no-such-route', 'chip'));
    await new Promise((x) => setTimeout(x, 50));
    assert.deepEqual(events, []);
    for (const v of ['false', '1', 'TRUE', ' true']) { process.env.LANGUAGE_FIRST_ENABLED = v; assert.equal((await call('POST', '/api/events/chip', { chipId: 'ar_booking' })).status, 404, v); }
});

test('flag OFF: a build carries no language-first props or events, even when the client sends them', async () => {
    await build({ prompt: SECRET, promptSource: 'chip', chipId: 'ar_booking', stream: false });
    assert.deepEqual(mine().map((e) => e.event), ['build_started']);
    assert.deepEqual(mine()[0].props, { source: 'web', build_kind: 'new', prompt_length_bucket: '40_99', plan_step_skipped: true, prompt_lang: 'und', prompt_script: 'latin' }); // growth props only
});

test('flag ON: chip route needs a signed-in person, a known chip id, and is rate limited', async () => {
    process.env.LANGUAGE_FIRST_ENABLED = 'true';
    verified = null;
    assert.equal((await call('POST', '/api/events/chip', { chipId: 'ar_booking', lang: 'ar' })).status, 401);
    verified = USER;
    const ok = await call('POST', '/api/events/chip', { chipId: 'ar_booking', lang: 'ar' }, { 'x-client-platform': 'web' });
    assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { success: true });
    await until(() => of('chip_tapped').length);
    assert.deepEqual(events, [{ user_id: USER, anon_id: null, event: 'chip_tapped', props: { chip_id: 'ar_booking', lang: 'ar', source: 'web' } }]);
    // bad bodies: 400 and nothing stored
    events = [];
    const bad = [{}, { chipId: 'made_up' }, { chipId: 'Lista de pedidos' }, { chipId: '__proto__' }, { chipId: 'constructor' }, { chipId: 'toString' }, { chipId: ['ar_booking'] }, { chipId: { x: 1 } }, { chipId: 'x'.repeat(1_000_000) }, { chipId: 42 }, { chipId: null }];
    for (const b of bad) assert.equal((await call('POST', '/api/events/chip', b)).status, 400, JSON.stringify(b).slice(0, 40));
    await new Promise((x) => setTimeout(x, 50));
    assert.deepEqual(events, []);
    // a set shown (the denominator): its own event, closed list
    events = [];
    assert.equal((await call('POST', '/api/events/chip', { shown: 'hinglish', lang: 'hi' })).status, 200); await until(() => of('chip_set_shown').length);
    assert.deepEqual(events, [{ user_id: USER, anon_id: null, event: 'chip_set_shown', props: { chip_set: 'hinglish', lang: 'hi', source: 'web' } }]);
    events = [];
    for (const b of [{ shown: 'made_up' }, { shown: '__proto__' }, { shown: { a: 1 } }, { shown: 'x'.repeat(1_000_000) }, { shown: 'ar', chipId: 'made_up' }]) assert.equal((await call('POST', '/api/events/chip', b)).status, 400);
    await new Promise((x) => setTimeout(x, 50)); assert.deepEqual(events, []);
    // a hostile lang is dropped by the recorder, never stored
    await call('POST', '/api/events/chip', { chipId: 'suggested', lang: 'jane@example.com' }); await until(() => of('chip_tapped').length);
    assert.deepEqual(of('chip_tapped')[0].props, { chip_id: 'suggested', source: 'web' });
    // one person, 30 a minute
    let last; for (let i = 0; i < 40; i++) last = (await call('POST', '/api/events/chip', { chipId: 'suggested' })).status;
    assert.equal(last, 429);
});

test('flag ON: a new build carries prompt_source, chip_id and prompt_lang, plus the two events; no text is stored', async () => {
    process.env.LANGUAGE_FIRST_ENABLED = 'true';
    await build({ prompt: 'Lista de pedidos para mi negocio, quiero una app', promptSource: 'edited-chip', chipId: 'es419_orders', stream: false });
    await until(() => of('prompt_lang').length);
    assert.deepEqual(mine().map((e) => e.event).sort(), ['build_started', 'prompt_lang', 'prompt_source']);
    assert.deepEqual(of('build_started')[0].props, { source: 'web', build_kind: 'new', prompt_length_bucket: '40_99', plan_step_skipped: true, prompt_source: 'edited-chip', chip_id: 'es419_orders', lf_lang: 'es', prompt_lang: 'es', prompt_script: 'latin' });
    assert.deepEqual(of('prompt_source')[0].props, { source: 'web', prompt_source: 'edited-chip', chip_id: 'es419_orders' });
    assert.deepEqual(of('prompt_lang')[0].props, { source: 'web', lf_lang: 'es' });
    assert.ok(!JSON.stringify(events).includes('pedidos'));
});

test('flag ON: the landing arm rides on build_started only, and only a known arm', async () => {
    process.env.LANGUAGE_FIRST_ENABLED = 'true';
    await build({ prompt: 'Order list app banao', landingArm: 'control', stream: false });
    assert.equal(of('build_started')[0].props.lf_arm, 'control'); assert.equal(of('prompt_lang')[0].props.lf_arm, undefined);
    events = []; await build({ prompt: 'Order list app banao', landingArm: 'treatment', stream: false });
    assert.equal(of('build_started')[0].props.lf_arm, undefined);
    process.env.LANGUAGE_FIRST_ENABLED = 'false'; events = []; await build({ prompt: 'Order list app banao', landingArm: 'chips', stream: false });
    assert.equal(of('build_started')[0].props.lf_arm, undefined);
});

test('flag ON: typed carries no chip id; hostile values are dropped; a client that says nothing leaves the source unset', async () => {
    process.env.LANGUAGE_FIRST_ENABLED = 'true';
    await build({ prompt: 'Buatkan aplikasi kasir untuk toko saya', promptSource: 'typed', chipId: 'id_sales', stream: false });
    assert.deepEqual([of('build_started')[0].props.prompt_source, of('build_started')[0].props.chip_id, of('build_started')[0].props.lf_lang], ['typed', undefined, 'id']);
    for (const [src, id] of [['__proto__', 'constructor'], [{ a: 1 }, ['x']], ['x'.repeat(1e6), 'y'.repeat(1e6)]]) {
        events = []; await build({ prompt: 'Order list app banao', promptSource: src, chipId: id, stream: false });
        const p = of('build_started')[0].props;
        assert.equal(p.prompt_source, undefined); assert.equal(p.chip_id, undefined); assert.equal(p.lf_lang, 'hi-Latn'); assert.equal(p.prompt_lang, 'und'); // growth detector on build_started abstains on four words; the language-first label says Hinglish
        assert.deepEqual(mine().map((e) => e.event).sort(), ['build_started', 'prompt_lang']); // no prompt_source event when the source is unknown
    }
});
