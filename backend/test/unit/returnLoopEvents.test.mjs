import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { createAppEvents, buildRow, cleanProps, projectAgeBucket, EVENTS, PROP_KEYS, PROMO_SURFACES } from '../../lib/appEvents.js';
import { createBuildEvents } from '../../lib/buildEvents.js';
import { createActivityRecorder } from '../../lib/activity.js';
import { createEventsRouter } from '../../routes/events.routes.js';

const PID = '0a1b2c3d-1111-2222-3333-444455556666';
const USER = '11111111-2222-3333-4444-555555555555';

test('every return loop event is on the allow-list and the three chip events are not (another change owns them)', () => {
    for (const e of ['project_opened', 'share_clicked', 'link_copied', 'visitor_kit_shown', 'door_shown', 'door_clicked', 'apk_export_started', 'apk_export_ready', 'apk_export_failed', 'app_visit', 'custom_domain_add_clicked', 'custom_domain_verified', 'tracked_link_clicked', 'return_mail_sent', 'return_mail_unsubscribed', 'return_mail_suppressed']) {
        assert.ok(EVENTS.includes(e), e);
        assert.ok(buildRow({ event: e, userId: USER }), e);
    }
    for (const e of ['chip_tapped']) assert.equal(EVENTS.includes(e), false);
});

test('new props: ids, closed lists and booleans only', () => {
    assert.deepEqual(cleanProps({ project_id: PID.toUpperCase(), method: 'whatsapp', door: 'domain', surface: 'visitor_kit', is_owner: false, referrer_kind: 'messaging', visits_bucket: 'zero', age_bucket: 'd1_3', republish: true, campaign: 'lapsed_visits', channel: 'email', returned_via: 'lapsed_edit', mail_reason: 'bounced' }),
        { project_id: PID, method: 'whatsapp', door: 'domain', surface: 'visitor_kit', is_owner: false, referrer_kind: 'messaging', visits_bucket: 'zero', age_bucket: 'd1_3', republish: true, campaign: 'lapsed_visits', channel: 'email', returned_via: 'lapsed_edit', mail_reason: 'bounced' });
    const hostile = ['jane@example.com', 'https://x.test/?a=1', 'My secret app title', 'x', '../../etc', 'lapsed_visits ', ''];
    for (const key of ['project_id', 'method', 'door', 'is_owner', 'referrer_kind', 'visits_bucket', 'age_bucket', 'republish', 'campaign', 'channel', 'returned_via', 'mail_reason']) {
        assert.ok(PROP_KEYS.includes(key), key);
        for (const h of hostile) assert.deepEqual(cleanProps({ [key]: h }), {}, `${key} accepted ${h}`);
    }
});

test('the project surfaces widen surface without letting promotions use them', () => {
    assert.equal(cleanProps({ surface: 'home_list' }).surface, 'home_list');
    assert.equal(cleanProps({ surface: 'banner' }).surface, 'banner');
    assert.equal(PROMO_SURFACES.includes('home_list'), false);
});

test('build events carry the project id (start, ready, failed)', async () => {
    const out = [];
    const be = createBuildEvents({ emit: (e, o) => out.push([e, o]) });
    be.buildStarted({ projectId: PID, userId: USER, source: 'web', prompt: 'x', kind: 'new' });
    await be.buildReady(PID, { userId: USER });
    await be.buildFailed([PID], { userId: USER, code: 'UNKNOWN' });
    assert.deepEqual(out.map(([e, o]) => [e, o.props.project_id]), [['build_started', PID], ['build_ready', PID], ['build_failed', PID]]);
});

test('app_open carries returned_via only when the header names a known update campaign', async () => {
    const rows = [];
    const req = (via) => ({ method: 'GET', path: '/api/projects', headers: { authorization: `Bearer a.${Buffer.from(JSON.stringify({ sub: USER })).toString('base64url')}.c`, ...(via ? { 'x-vb-via': via } : {}) } });
    for (const [via, want] of [['lapsed_visits', 'lapsed_visits'], ['https://evil.test', undefined], [undefined, undefined], ['jane@example.com', undefined]]) {
        const rec = createActivityRecorder({ verify: async () => USER, record: async (e, o) => { rows.push(o.props); return { ok: true }; } });
        await rec.note(req(via));
        assert.equal(rows.at(-1).returned_via, want, String(via));
    }
});

async function client({ owned = true, ...opts } = {}) {
    const emitted = []; const lookups = [];
    const app = express(); app.use(express.json({ limit: '4kb' }));
    let now = 1000;
    const projects = { from: (t) => ({ select: () => ({ eq: (c1, v1) => ({ eq: (c2, v2) => ({ maybeSingle: async () => { lookups.push([t, v1, v2]); return { data: owned ? { id: v1 } : null, error: null }; } }) }) }) }) };
    app.use('/api/events', createEventsRouter({ verifyUser: async (r) => { lookups.push(['verify']); return r.headers.authorization ? USER : null; }, events: { emit: (e, o) => emitted.push([e, o]), record: async () => ({ ok: true }) }, client: projects, now: () => now, ...opts }));
    const srv = await listen(app);
    const post = (body, headers = { authorization: 'Bearer x' }) => fetch(`${srv.base}/api/events/client`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', ...headers }, body: JSON.stringify(body) });
    return { emitted, lookups, post, srv, tick: (ms) => { now += ms; }, settle: () => new Promise((r) => setTimeout(r, 15)) };
}

test('POST /api/events/client: valid events are emitted for the verified user, with only the props that event is meant to carry', async () => {
    const c = await client();
    try {
        for (const body of [
            { event: 'project_opened', projectId: PID, surface: 'home_list' },
            { event: 'share_clicked', projectId: PID, method: 'whatsapp', surface: 'visitor_kit' },
            { event: 'link_copied', projectId: PID, surface: 'visitor_kit' },
            { event: 'visitor_kit_shown', projectId: PID, visitsBucket: 'zero' },
            { event: 'door_shown', door: 'payments', surface: 'project_page' },
            { event: 'door_clicked', door: 'payments', surface: 'project_page' },
            { event: 'custom_domain_add_clicked', projectId: PID, surface: 'publish_dialog' },
        ]) { const r = await c.post(body); assert.equal(r.status, 200, JSON.stringify(body)); }
        await c.settle();
        assert.equal(c.emitted.length, 7);
        const by = Object.fromEntries(c.emitted.map(([e, o]) => [e, o]));
        assert.deepEqual(by.share_clicked, { userId: USER, pool: 'client', props: { project_id: PID, method: 'whatsapp', surface: 'visitor_kit', source: 'web' } });
        assert.deepEqual(by.link_copied.props, { surface: 'visitor_kit', source: 'web' }, 'no project id where the funnel does not need it');
        assert.deepEqual(by.custom_domain_add_clicked.props, { surface: 'publish_dialog', source: 'web' });
        assert.deepEqual(by.visitor_kit_shown.props, { project_id: PID, visits_bucket: 'zero', source: 'web' });
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: a prop the event does not carry is dropped, not stored', async () => {
    const c = await client();
    try {
        await c.post({ event: 'project_opened', projectId: PID, door: 'domain', visitsBucket: '10plus', method: 'qr', surface: 'email' });
        await c.settle();
        assert.deepEqual(c.emitted[0][1].props, { project_id: PID, surface: 'email', source: 'web' });
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: a project that is not the caller\'s (or does not exist) records nothing', async () => {
    const c = await client({ owned: false });
    try {
        assert.equal((await c.post({ event: 'share_clicked', projectId: PID, method: 'link' })).status, 200, 'the answer does not reveal it');
        assert.equal((await c.post({ event: 'project_opened', projectId: PID })).status, 200);
        await c.settle();
        assert.deepEqual(c.emitted, []);
        assert.deepEqual(c.lookups.filter((l) => l[0] === 'projects').map((l) => l.slice(1)), [[PID, USER], [PID, USER]], 'checked against the verified user, not a body field');
        // events with no project need no lookup
        await c.post({ event: 'door_clicked', door: 'domain' });
        await c.settle();
        assert.equal(c.emitted.length, 1);
        assert.equal(c.lookups.filter((l) => l[0] === 'projects').length, 2);
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: a hung ownership lookup gives up after a timeout, and only a few can be waiting at once', async () => {
    const pending = []; const never = new Promise(() => {});
    const hung = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => { pending.push(1); return never; } }) }) }) }) };
    const c = await client({ client: hung, lookupTimeoutMs: 40, maxLookups: 3 });
    try {
        for (let i = 0; i < 10; i++) assert.equal((await c.post({ event: 'project_opened', projectId: PID })).status, 200);
        await c.settle();
        assert.equal(pending.length, 3, 'at most 3 lookups wait at once; the rest are dropped');
        await new Promise((r) => setTimeout(r, 80));
        for (let i = 0; i < 2; i++) await c.post({ event: 'project_opened', projectId: PID });
        await c.settle();
        assert.equal(pending.length, 5, 'after the timeout the slots are free again');
        assert.deepEqual(c.emitted, []);
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: a failing ownership lookup records nothing and never errors', async () => {
    const c = await client({ client: { from: () => { throw new Error('db down'); } } });
    try {
        assert.equal((await c.post({ event: 'project_opened', projectId: PID })).status, 200);
        await c.settle();
        assert.deepEqual(c.emitted, []);
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: anonymous, unknown, hostile or incomplete events are refused and nothing is emitted', async () => {
    const c = await client();
    try {
        assert.equal((await c.post({ event: 'project_opened', projectId: PID }, {})).status, 401);
        for (const body of [
            { event: 'build_started', projectId: PID }, { event: 'app_open' }, { event: 'constructor' }, { event: '__proto__' }, {},
            { event: 'project_opened' }, { event: 'project_opened', projectId: 'jane@example.com' },
            { event: 'share_clicked', projectId: PID, method: 'sms' }, { event: 'share_clicked', projectId: PID },
            { event: 'door_clicked', door: 'a secret door' },
        ]) assert.equal((await c.post(body)).status, 400, JSON.stringify(body));
        await c.settle();
        assert.deepEqual(c.emitted, []);
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: the address window comes BEFORE the sign-in lookup, so junk tokens cost no lookups', async () => {
    const c = await client();
    try {
        let last;
        for (let i = 0; i < 130; i++) last = await c.post({ event: 'link_copied' }, { authorization: `Bearer junk-${i}` });
        assert.equal(last.status, 429);
        assert.equal(c.lookups.filter((l) => l[0] === 'verify').length, 120, 'at most 120 lookups a minute from one address');
        c.tick(61_000);
        assert.equal((await c.post({ event: 'link_copied' })).status, 200);
    } finally { await c.srv.close(); }
});

test('POST /api/events/client: 60 a minute per person, then 429, then it resets', async () => {
    const c = await client();
    try {
        for (let i = 0; i < 60; i++) assert.equal((await c.post({ event: 'link_copied' })).status, 200);
        assert.equal((await c.post({ event: 'link_copied' })).status, 429);
        c.tick(61_000);
        assert.equal((await c.post({ event: 'link_copied' })).status, 200);
        await c.settle();
        assert.equal(c.emitted.length, 61);
    } finally { await c.srv.close(); }
});

test('client events have their own small slot pool: a stuck client burst cannot starve build events, and the other way round', () => {
    const inserts = []; let release = () => {};
    const hang = new Promise((r) => { release = r; });
    const client = { from: () => ({ insert(row) { inserts.push(row.event); const b = { abortSignal: () => b, then: (a, r) => hang.then(() => ({ error: null })).then(a, r) }; return b; } }) };
    const ev = createAppEvents({ getClient: () => client, maxInFlight: 3, maxClientInFlight: 2, timeoutMs: 10_000, log: { warn() {} } });
    for (let i = 0; i < 10; i++) ev.emit('link_copied', { userId: USER, props: { surface: 'visitor_kit' }, pool: 'client' });
    assert.equal(inserts.length, 2, 'the client pool is bounded');
    for (let i = 0; i < 10; i++) ev.emit('build_started', { userId: USER, props: {} });
    assert.equal(inserts.filter((e) => e === 'build_started').length, 3, 'build events still have all their slots');
    release();
});

test('projectAgeBucket: only a bucket, and nothing for an unreadable date', () => {
    const now = Date.parse('2026-11-29T12:00:00Z');
    assert.equal(projectAgeBucket('2026-11-29T01:00:00Z', now), 'same_day');
    assert.equal(projectAgeBucket('2026-11-27T12:00:00Z', now), 'd1_3');
    assert.equal(projectAgeBucket('2026-11-01T00:00:00Z', now), 'd4plus');
    for (const bad of [undefined, null, 'x', '']) assert.equal(projectAgeBucket(bad, now), undefined);
});

test('server.js mounts the small body parser for the client events route before the 50 MB one', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
    const small = src.indexOf("app.use('/api/events/client', express.json({ limit: '4kb' }))");
    const big = src.indexOf("express.json({ limit: '50mb' })");
    assert.ok(small > 0 && big > 0 && small < big);
});
