import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createGrowth, pickContext, isTrustedActor } from '../../lib/growth.js';
import { createAppEvents, buildRow, cleanProps, EVENTS, PROP_KEYS } from '../../lib/appEvents.js';
import { createBuildEvents } from '../../lib/buildEvents.js';

const quiet = { warn() {}, log() {}, error() {} };
const matcher = (internal = false) => ({ isInternal: async () => internal });

function fakeClient({ row = null, selectError = null, updateError = null, projectRows = [], projectError = null, hang = false } = {}) {
    const calls = [];
    const client = { calls, from: (table) => {
        const q = { table, op: 'select', payload: null, filters: [] };
        const b = new Proxy({}, { get(_t, prop) {
            if (prop === 'then') return (res, rej) => Promise.resolve(run(q)).then(res, rej);
            if (prop === 'update') return (p) => { q.op = 'update'; q.payload = p; return b; };
            if (prop === 'maybeSingle') return () => { q.single = true; return b; };
            return (...args) => { q.filters.push([String(prop), ...args]); return b; };
        } });
        const run = (x) => {
            calls.push({ table: x.table, op: x.op, payload: x.payload, filters: x.filters });
            if (hang) return new Promise(() => {});
            if (x.op === 'update') return { error: updateError };
            if (x.table === 'users') return { data: row, error: selectError };
            return { data: projectRows, error: projectError };
        };
        return b;
    } };
    return client;
}
const at = (minutesAgo) => ({ created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });

test('pickContext keeps only the four growth keys with real values', () => {
    assert.deepEqual(pickContext({ locale: 'en-US', country: '', prompt_lang: 'es', prompt_script: null, other: 'x', email: 'a@b.c' }), { locale: 'en-US', prompt_lang: 'es' });
    assert.deepEqual(pickContext(undefined), {});
});

test('onUser (new): writes locale and country, sets the flag only for internal accounts, returns the signup props', async () => {
    const client = fakeClient();
    const g = createGrowth({ getClient: () => client, matcher: matcher(false), log: quiet });
    assert.deepEqual(await g.onUser({ userId: 'u1', email: 'a@b.c', locale: 'pt-BR', country: 'BR', uiLanguage: 'pt', isNew: true }), { locale: 'pt-BR', country: 'BR', ui_lang: 'pt', internal: false });
    assert.deepEqual(client.calls.find((c) => c.op === 'update').payload, { locale: 'pt-BR', country: 'BR', ui_language: 'pt' });
    const c2 = fakeClient();
    const g2 = createGrowth({ getClient: () => c2, matcher: matcher(true), log: quiet });
    assert.equal((await g2.onUser({ userId: 'u2', isNew: true })).internal, true);
    assert.deepEqual(c2.calls.find((c) => c.op === 'update').payload, { is_internal: true });
});

test('onUser (existing): fills only what is empty and never clears the flag', async () => {
    const client = fakeClient({ row: { locale: 'fr-FR', country: null, is_internal: true } });
    const g = createGrowth({ getClient: () => client, matcher: matcher(false), log: quiet });
    const out = await g.onUser({ userId: 'u1', locale: 'de-DE', country: 'DE' });
    assert.deepEqual(client.calls.find((c) => c.op === 'update').payload, { country: 'DE' });
    assert.deepEqual(out, { locale: 'fr-FR', country: 'DE', internal: true });
    const again = await g.onUser({ userId: 'u1', locale: 'de-DE', country: 'DE' });
    assert.equal(client.calls.filter((c) => c.op === 'update').length, 1, 'cached: nothing more to write');
    assert.equal(again.internal, true);
});

test('missing growth columns: no throw, the write is skipped, and it retries after the back-off', async () => {
    let t = 0;
    const client = fakeClient({ updateError: { code: '42703', message: 'column "locale" does not exist' } });
    const g = createGrowth({ getClient: () => client, matcher: matcher(false), now: () => t, log: quiet });
    await g.onUser({ userId: 'u1', locale: 'en-US', isNew: true });
    const n = client.calls.length;
    await g.onUser({ userId: 'u2', locale: 'en-US', isNew: true });
    assert.equal(client.calls.length, n, 'no new write inside the back-off');
    t = 120_000;
    await g.onUser({ userId: 'u3', locale: 'en-US', isNew: true });
    assert.ok(client.calls.length > n);
    assert.deepEqual(await g.userContext('x'), {}, 'lookup also quiet');
});

test('a throwing client never breaks any entry point', async () => {
    const g = createGrowth({ getClient: () => { throw new Error('db down'); }, matcher: matcher(false), log: quiet });
    assert.deepEqual(await g.userContext('u'), {});
    assert.deepEqual(await g.enrichProps('u'), {});
    assert.equal(typeof (await g.onUser({ userId: 'u', locale: 'en-US' })), 'object');
    assert.equal(await g.recordProject({ projectId: 'p', userId: 'u', ctx: { prompt_lang: 'es' }, milestones: true }), undefined);
    assert.deepEqual(await g.projectContext('p'), {});
});

test('recordProject: writes the context and the origin, falls back to the stored locale for a proved caller', async () => {
    const client = fakeClient({ row: { locale: 'ar-EG', country: 'EG', is_internal: false } });
    const g = createGrowth({ getClient: () => client, matcher: matcher(false), log: quiet });
    await g.recordProject({ projectId: 'p1', userId: 'u1', ctx: { prompt_lang: 'ar', prompt_script: 'arabic', locale: null, country: null }, origin: 'generate', trusted: true });
    assert.deepEqual(client.calls.find((c) => c.table === 'projects' && c.op === 'update').payload, { locale: 'ar-EG', country: 'EG', prompt_lang: 'ar', prompt_script: 'arabic', growth_origin: 'generate' });
    const c2 = fakeClient();
    await createGrowth({ getClient: () => c2, matcher: matcher(false), log: quiet }).recordProject({ projectId: 'p2', userId: 'u1', ctx: { prompt_lang: 'es' }, origin: 'nonsense', trusted: false });
    assert.ok(!('growth_origin' in c2.calls.find((c) => c.op === 'update').payload), 'an unknown origin is never written');
});

// readyMilestones: the milestones a READY build earns, from the person's earlier ready, generated projects.
const ms = async (projectRows, extra = {}) => createGrowth({ getClient: () => fakeClient({ projectRows, ...extra }), matcher: matcher(false), log: quiet }).readyMilestones({ userId: 'u1', projectId: 'now' });

test('readyMilestones: the first project that built is first_project + first_build_success; the second is second_project', async () => {
    assert.deepEqual((await ms([])).events, ['first_project', 'first_build_success']);
    assert.deepEqual((await ms([at(900)])).events, ['second_project'], 'an older person building a second project');
    assert.deepEqual((await ms([at(900), at(600)])), { events: [], settled: true });
    assert.deepEqual((await ms([at(900), at(600), at(10)])), { events: [], settled: true }, 'the fourth is no milestone');
});

test('readyMilestones: two builds finishing together each see the other; both send what the other may have missed (the index keeps one)', async () => {
    assert.deepEqual((await ms([at(1)])).events, ['first_project', 'second_project', 'first_build_success'], 'one other ready build a minute ago');
    assert.deepEqual((await ms([at(3), at(1)])).events, ['first_project', 'second_project', 'first_build_success'], 'two others, one burst');
    assert.deepEqual((await ms([at(900), at(1)])).events, [], 'two earlier, only one of them recent: not a burst');
});

test('readyMilestones: only ready generated projects are asked for (failed, building, forks and saved bundles never count)', async () => {
    const client = fakeClient({ projectRows: [] });
    await createGrowth({ getClient: () => client, matcher: matcher(false), log: quiet }).readyMilestones({ userId: 'u1', projectId: 'now' });
    const q = client.calls.find((c) => c.table === 'projects');
    const has = (name, ...args) => q.filters.some((f) => f[0] === name && args.every((a, i) => f[i + 1] === a));
    assert.ok(has('eq', 'status', 'ready'), 'failed and building rows are left out');
    assert.ok(has('or', 'growth_origin.is.null,growth_origin.eq.generate'), 'forks and saved rows are left out, unmarked older rows count');
    assert.ok(has('eq', 'creator_id', 'u1') && has('neq', 'id', 'now'), 'this person, and not this very build');
});

test('readyMilestones: any error, a missing column or a slow database means no events', async () => {
    assert.deepEqual((await ms([], { projectError: { code: '42703', message: 'column projects.growth_origin does not exist' } })).events, []);
    assert.deepEqual((await ms([], { projectError: { code: '57014' } })).events, []);
    const failing = createGrowth({ getClient: () => ({ from: () => { throw new Error('x'); } }), matcher: matcher(false), log: quiet });
    assert.deepEqual(await failing.readyMilestones({ userId: 'u1' }), { events: [], settled: false });
    const slow = createGrowth({ getClient: () => fakeClient({ hang: true }), matcher: matcher(false), dbTimeoutMs: 30, log: quiet });
    assert.deepEqual((await slow.readyMilestones({ userId: 'u1' })).events, []);
    assert.deepEqual((await createGrowth({ getClient: () => null, matcher: matcher(false), log: quiet }).readyMilestones({ userId: 'u1' })).events, []);
});

test('recordProject by a caller who did not prove who they are: only the project row is tagged; no person write', async () => {
    for (const trusted of [false, Promise.resolve(false), undefined]) {
        const client = fakeClient({ row: { locale: 'fr-FR', country: 'FR', is_internal: false } });
        const g = createGrowth({ getClient: () => client, matcher: matcher(true), log: quiet });
        await g.recordProject({ projectId: 'p1', userId: 'victim', ctx: { locale: 'en-US', country: 'US', prompt_lang: 'es', prompt_script: 'latin' }, origin: 'generate', trusted });
        assert.equal(client.calls.filter((c) => c.table === 'users').length, 0, 'the person\'s row is neither read nor written');
        assert.deepEqual(client.calls.find((c) => c.op === 'update').payload, { locale: 'en-US', country: 'US', prompt_lang: 'es', prompt_script: 'latin', growth_origin: 'generate' });
    }
});

test('isTrustedActor: a token for that id or a valid internal signature; nothing else', async () => {
    const yes = await isTrustedActor({}, 'u1', { verify: async () => 'u1', internal: () => 'absent' });
    const internal = await isTrustedActor({}, 'tg_1', { verify: async () => null, internal: () => 'valid' });
    const other = await isTrustedActor({}, 'u1', { verify: async () => 'someone-else', internal: () => 'absent' });
    const none = await isTrustedActor({}, 'u1', { verify: async () => null, internal: () => 'invalid' });
    const noId = await isTrustedActor({}, '', { verify: async () => 'u1', internal: () => 'valid' });
    const boom = await isTrustedActor({}, 'u1', { verify: async () => { throw new Error('x'); }, internal: () => 'absent' });
    assert.deepEqual([yes, internal, other, none, noId, boom], [true, true, false, false, false, false]);
});

test('database calls are time-boxed: a hanging database cannot hold a signup or a project write', async () => {
    const g = createGrowth({ getClient: () => fakeClient({ hang: true }), matcher: matcher(false), dbTimeoutMs: 40, log: quiet });
    const t0 = Date.now();
    const out = await g.onUser({ userId: 'u1', locale: 'de-DE', country: 'DE', uiLanguage: 'de', isNew: true });
    assert.deepEqual(out, { locale: 'de-DE', country: 'DE', ui_lang: 'de' }, 'what the request itself says');
    assert.deepEqual(await g.userContext('u2'), {});
    assert.deepEqual(await g.projectContext('p'), {});
    await g.recordProject({ projectId: 'p', userId: 'u1', ctx: { prompt_lang: 'de' }, trusted: true, milestones: true });
    assert.ok(Date.now() - t0 < 1500);
});

test('a person with no users row is cached as a miss for a short time, so every event does not look them up again', async () => {
    let t = 0;
    const client = fakeClient({ row: null });
    const g = createGrowth({ getClient: () => client, matcher: matcher(false), now: () => t, missTtlMs: 30_000, log: quiet });
    await g.enrichProps('ghost'); await g.enrichProps('ghost'); await g.enrichProps('ghost');
    assert.equal(client.calls.filter((c) => c.table === 'users').length, 1);
    t = 31_000;
    await g.enrichProps('ghost');
    assert.equal(client.calls.filter((c) => c.table === 'users').length, 2);
});

test('warnings are kept per kind of error: a later, different error is not hidden by an earlier one', async () => {
    const lines = [];
    const log = { warn: (m) => lines.push(m) };
    let err = { code: '42703', message: 'column does not exist' };
    const g = createGrowth({ getClient: () => fakeClient({ updateError: err }), matcher: matcher(false), now: () => 0, retryAfterMs: 0, log });
    await g.onUser({ userId: 'a', locale: 'en-US', isNew: true });
    err = { code: '57014' };
    const g2 = createGrowth({ getClient: () => fakeClient({ updateError: err }), matcher: matcher(false), now: () => 0, retryAfterMs: 0, log });
    await g2.onUser({ userId: 'b', locale: 'en-US', isNew: true });
    assert.equal(lines.length, 2);
    assert.match(lines[0], /not in the database yet/);
    assert.match(lines[1], /code=57014/);
    await g2.onUser({ userId: 'c', locale: 'en-US', isNew: true });
    assert.equal(lines.length, 2, 'the same kind is reported once');
});

test('enrichProps: internal is only reported for a person who has a row', async () => {
    const g = createGrowth({ getClient: () => fakeClient({ row: { locale: 'ru', country: 'RU', is_internal: false } }), matcher: matcher(false), log: quiet });
    assert.deepEqual(await g.enrichProps('u'), { locale: 'ru', country: 'RU', internal: false });
    const none = createGrowth({ getClient: () => fakeClient({ row: null }), matcher: matcher(false), log: quiet });
    assert.deepEqual(await none.enrichProps('u'), {});
});

// ----- events ---------------------------------------------------------------------------------------------------------------
test('the new events and props are on the allow-list and only accept closed shapes', () => {
    for (const e of ['first_project', 'second_project', 'first_build_success', 'signup_completed', 'build_failed']) assert.ok(EVENTS.includes(e), e);
    for (const k of ['locale', 'country', 'prompt_lang', 'prompt_script', 'internal']) assert.ok(PROP_KEYS.includes(k), k);
    assert.deepEqual(cleanProps({ locale: 'pt-BR', country: 'BR', prompt_lang: 'und', prompt_script: 'cyrillic', internal: true }), { locale: 'pt-BR', country: 'BR', prompt_lang: 'und', prompt_script: 'cyrillic', internal: true });
    assert.deepEqual(cleanProps({ locale: 'not a locale', country: 'Brazil', prompt_lang: 'Quiero una app', prompt_script: 'klingon', internal: 'yes', ip: '203.0.113.9', prompt: 'x', email: 'a@b.c' }), {});
    assert.equal(buildRow({ event: 'first_project', userId: 'u', props: { prompt_lang: 'es' } }).event, 'first_project');
});

test('the recorder adds the person\'s context to every event; props the caller passed win; a slow lookup never holds the event', async () => {
    const rows = [];
    const client = { from: () => ({ insert: (r) => { rows.push(r); return Promise.resolve({ error: null }); } }) };
    const ev = createAppEvents({ getClient: () => client, log: quiet, enrich: async () => ({ locale: 'tr-TR', country: 'TR', internal: false }) });
    await ev.record('publish', { userId: 'u1', props: { source: 'web' } });
    await ev.record('build_started', { userId: 'u1', props: { country: 'DE' } });
    await ev.record('account_deleted', { props: { source: 'web' } });
    assert.deepEqual(rows[0].props, { locale: 'tr-TR', country: 'TR', internal: false, source: 'web' });
    assert.equal(rows[1].props.country, 'DE');
    assert.deepEqual(rows[2].props, { source: 'web' }, 'no person, no context');
    const slow = createAppEvents({ getClient: () => client, log: quiet, enrichTimeoutMs: 20, enrich: () => new Promise(() => {}) });
    const t = Date.now();
    const r = await slow.record('publish', { userId: 'u1', props: { source: 'web' } });
    assert.equal(r.ok, true); assert.ok(Date.now() - t < 500);
    const broken = createAppEvents({ getClient: () => client, log: quiet, enrich: async () => { throw new Error('x'); } });
    assert.equal((await broken.record('publish', { userId: 'u1' })).ok, true);
});

test('buildEvents: milestones only for a build that finished ready, whose person proved who they were, with the build\'s language', async () => {
    const emitted = [];
    const asked = [];
    let result = { events: ['first_project', 'first_build_success'], settled: false };
    const be = createBuildEvents({ emit: (e, o) => emitted.push([e, o]), projectContext: async () => ({ prompt_lang: 'zh', prompt_script: 'cjk' }), readyMilestones: async (a) => { asked.push(a); return result; } });
    be.buildStarted({ projectId: 'p1', userId: 'u1', source: 'android', prompt: 'x'.repeat(50), trusted: Promise.resolve(true), ctx: { prompt_lang: 'es', prompt_script: 'latin', locale: 'es-MX', country: 'MX', junk: 'no' } });
    await be.buildReady('p1', {});
    assert.deepEqual(emitted.map((e) => e[0]), ['build_started', 'build_ready', 'first_project', 'first_build_success']);
    assert.equal(emitted[0][1].props.prompt_lang, 'es'); assert.ok(!('junk' in emitted[0][1].props));
    assert.equal(emitted[2][1].props.prompt_lang, 'es');
    assert.deepEqual(asked, [{ userId: 'u1', projectId: 'p1' }], 'asked about this person and this build');
    // a failed build earns nothing, and does not ask
    emitted.length = 0; asked.length = 0;
    be.buildStarted({ projectId: 'p2', userId: 'u1', source: 'android', prompt: 'x', trusted: Promise.resolve(true), ctx: {} });
    await be.buildFailed('p2', { code: 'WORKER_ERROR' });
    assert.deepEqual(emitted.map((e) => e[0]), ['build_started', 'build_failed']); assert.equal(asked.length, 0);
});

test('buildEvents: a person who did not prove who they are, or a build this process never saw start, earns no milestone', async () => {
    const emitted = []; let asked = 0;
    const be = createBuildEvents({ emit: (e) => emitted.push(e), readyMilestones: async () => { asked++; return { events: ['first_project'], settled: false }; } });
    be.buildStarted({ projectId: 'a', userId: 'victim', source: 'web', prompt: 'x', trusted: Promise.resolve(false), ctx: {} });
    await be.buildReady('a', {});
    be.buildStarted({ projectId: 'b', userId: 'victim', source: 'web', prompt: 'x', ctx: {} }); // no proof given at all
    await be.buildReady('b', {});
    await be.buildReady('never-started', { userId: 'victim' });
    assert.deepEqual(emitted.filter((e) => e !== 'build_started'), ['build_ready', 'build_ready', 'build_ready']);
    assert.equal(asked, 0);
});

test('buildEvents: a person clearly past the milestones is not asked again by this process', async () => {
    let asked = 0;
    const be = createBuildEvents({ emit: () => {}, readyMilestones: async () => { asked++; return { events: [], settled: true }; } });
    for (const id of ['a', 'b', 'c']) { be.buildStarted({ projectId: id, userId: 'u9', source: 'web', prompt: 'x', trusted: true, ctx: {} }); await be.buildReady(id, {}); }
    assert.equal(asked, 1);
});

// ----- migration files --------------------------------------------------------------------------------------------------------
const here = path.dirname(fileURLToPath(import.meta.url));
const sql = (rel) => readFileSync(path.join(here, '../../supabase', rel), 'utf8');

test('migrations are additive and idempotent, have a rollback, and hold no real addresses', () => {
    const m1 = sql('migrations/20261128000300_growth_signals.sql');
    const m2 = sql('migrations/20261128000400_growth_views.sql');
    for (const stmt of m1.split(';')) {
        const s = stmt.replace(/--.*$/gm, '').trim();
        if (/^alter table/i.test(s) && !/enable row level security/i.test(s)) assert.ok(/add column if not exists/i.test(s) && !/drop /i.test(s), s.slice(0, 60));
        if (/^create (unique )?index/i.test(s)) assert.ok(/if not exists/i.test(s), s.slice(0, 60));
        if (/^create table/i.test(s)) assert.ok(/if not exists/i.test(s), s.slice(0, 60));
    }
    const code1 = m1.replace(/--.*$/gm, '');
    assert.ok(!/\b(drop|truncate)\b/i.test(code1), 'no destructive statement');
    assert.deepEqual([...code1.matchAll(/delete from ([\w.]+)[\s\S]*?;/gi)].map((x) => x[1]), ['public.app_events'], 'the only delete is the milestone de-duplication');
    assert.ok(/e\.event in \('first_project', 'second_project', 'first_build_success'\)/.test(code1), 'and it touches only the milestone events');
    assert.ok(code1.indexOf('delete from public.app_events') < code1.indexOf('create unique index if not exists app_events_milestone_once'), 'duplicates go before the index');
    assert.ok(/APPLY THIS MIGRATION BEFORE DEPLOYING THE BACKEND/.test(m1));
    assert.ok(!/create view/i.test(m2.replace(/create or replace view/gi, '')), 'views are create or replace');
    for (const f of ['rollback/20261128000300_growth_signals.down.sql', 'rollback/20261128000400_growth_views.down.sql']) assert.ok(existsSync(path.join(here, '../../supabase', f)), f);
    for (const f of [m1, m2, sql('backfill/20261128_growth_internal_backfill.sql'), sql('backfill/20261128_growth_internal_preview.sql'), sql('backfill/internal_allowlist.example.sql')]) {
        const addresses = (f.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g) || []).filter((a) => !/@example\./.test(a));
        assert.deepEqual(addresses, [], 'only placeholder addresses');
    }
});

test('view definitions: security_invoker, only the base view reads public.users, the rest go through it (the Postgres test checks the output)', () => {
    const m2 = sql('migrations/20261128000400_growth_views.sql');
    assert.ok(/from public\.users u\s+where not u\.is_internal/i.test(m2), 'the base view filters internal');
    const parts = m2.split(/create or replace view /i).slice(1).map((x) => x.split(/\n-- Server-side only/)[0]);
    assert.ok(parts.length >= 7);
    for (const body of parts) {
        const name = /^public\.(vb_growth_\w+)/.exec(body)[1];
        assert.ok(/^public\.\w+ with \(security_invoker = true\) as/.test(body), `${name} is security_invoker`);
        const code = body.replace(/--.*$/gm, '');
        if (name !== 'vb_growth_users') assert.ok(!/public\.users\b/.test(code), `${name} must not read public.users directly`);
        if (name !== 'vb_growth_users') assert.ok(/vb_growth_(users|projects|user_funnel|funnel_by_segment)/.test(code), `${name} reads through a filtered view`);
    }
    const tail = m2.slice(m2.indexOf('revoke all on'));
    for (const body of parts) { const name = /^public\.(vb_growth_\w+)/.exec(body)[1]; assert.ok(tail.includes(`public.${name}`), `${name} is revoked from the browser roles`); }
    assert.ok(/from public, anon, authenticated/.test(tail));
    const backfill = sql('backfill/20261128_growth_internal_backfill.sql');
    assert.ok(/set is_internal = true/.test(backfill) && !/set is_internal = false/.test(backfill.replace(/--.*$/gm, '')));
});
