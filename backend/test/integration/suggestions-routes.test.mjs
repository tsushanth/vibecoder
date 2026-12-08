import '../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
import { signToken } from '../../lib/nextStepToken.js';
const { supabase } = await import('../../config/database.js');
const { createSuggestionsRouter } = await import('../../routes/suggestions.routes.js');
const { createSuggestionPrefs } = await import('../../lib/suggestionPrefs.js');

const ENV = { NEXT_STEPS_TOKEN_SECRET: 'integration-test-secret-not-for-production-01' };
const ME = 'user-me'; const OTHER = 'user-other';
const P1 = '00000000-0000-4000-8000-000000000001'; const P2 = '00000000-0000-4000-8000-000000000002'; const N1 = '00000000-0000-4000-8000-000000000009';
let users; let projects; let log; let events; let missingColumns; let clock = Date.parse('2026-12-10T12:00:00Z');
const get = (q, col) => q.filters.find((f) => f[0] === 'eq' && f[1] === col)?.[2];
stubSupabase(supabase, (q) => {
    const MISSING = { code: '42703', message: 'column does not exist' };
    if (q.table === 'users') {
        if (missingColumns) return { data: null, error: MISSING };
        const row = users[get(q, 'user_id')];
        if (q.op === 'update') { if (row) Object.assign(row, q.payload); return { data: row ? [{ user_id: get(q, 'user_id') }] : [], error: null }; }
        return { data: row || null, error: null };
    }
    if (q.table === 'projects') {
        if (missingColumns) return { data: null, error: MISSING };
        const row = projects[get(q, 'id')];
        const mine = row && (q.op !== 'update' || row.creator_id === get(q, 'creator_id'));
        if (q.op === 'update') { if (mine) Object.assign(row, q.payload); return { data: mine ? [{ id: get(q, 'id') }] : [], error: null }; }
        return { data: row || null, error: null };
    }
    if (q.table === 'next_step_notifications' && q.op === 'update') {
        const row = log[get(q, 'id')];
        const ok = row && row.user_id === get(q, 'user_id') && !row.opened_at;
        if (ok) Object.assign(row, q.payload);
        return { data: ok ? [{ channel: row.channel, idea_ids: row.idea_ids, project_id: row.project_id }] : [], error: null };
    }
    if (q.table === 'next_step_notifications' && q.op === 'select') {
        const row = log[get(q, 'id')];
        return { data: row && row.user_id === get(q, 'user_id') ? { channel: row.channel, idea_ids: row.idea_ids, project_id: row.project_id } : null, error: null };
    }
    return { data: [], error: null };
});
let srv; let who = ME;
const emitted = [];
before(async () => {
    const prefs = createSuggestionPrefs({ client: supabase, ttlMs: 0 });
    const app = express(); app.use(express.json());
    app.use('/api/suggestions', createSuggestionsRouter({ verifyUser: async (req) => (req.get('authorization') ? who : null), client: supabase, prefs, events: { emit: (e, o) => emitted.push([e, o]) }, now: () => clock, env: ENV }));
    srv = await listen(app);
});
after(async () => { await srv.close(); });
beforeEach(() => {
    users = { [ME]: { suggestion_notifications_enabled: true }, [OTHER]: { suggestion_notifications_enabled: true } };
    projects = { [P1]: { creator_id: ME, suggestions_enabled: true }, [P2]: { creator_id: OTHER, suggestions_enabled: true } };
    log = { [N1]: { user_id: ME, channel: 'email', opened_at: null, project_id: P1, idea_ids: ['dark_mode', 'chart', 'sound'] } };
    emitted.length = 0; missingColumns = false; who = ME; clock = Date.parse('2026-12-10T12:00:00Z');
});
const call = (m, p, body, auth = true) => fetch(`${srv.base}${p}`, { method: m, headers: { 'content-type': 'application/json', ...(auth && { authorization: 'Bearer t' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
const tok = (o) => signToken({ now: clock, env: ENV, ...o });

test('account switch: signed in only; reads on, writes off and on again, validates the body, records the switch without words', async () => {
    assert.equal((await call('GET', '/api/suggestions/settings', undefined, false)).status, 401);
    assert.equal((await call('PUT', '/api/suggestions/settings', { enabled: false }, false)).status, 401);
    assert.deepEqual(await (await call('GET', '/api/suggestions/settings')).json(), { enabled: true, available: true });
    assert.equal((await call('PUT', '/api/suggestions/settings', { enabled: 'no' })).status, 400);
    assert.equal(users[ME].suggestion_notifications_enabled, true);
    assert.deepEqual(await (await call('PUT', '/api/suggestions/settings', { enabled: false })).json(), { success: true, enabled: false });
    assert.equal(users[ME].suggestion_notifications_enabled, false); assert.equal(users[OTHER].suggestion_notifications_enabled, true);
    assert.equal((await (await call('GET', '/api/suggestions/settings')).json()).enabled, false);
    await call('PUT', '/api/suggestions/settings', { enabled: true });
    assert.equal(users[ME].suggestion_notifications_enabled, true);
    assert.deepEqual(emitted.map(([e, o]) => [e, o.props.scope, o.props.enabled, o.props.switch_via]), [['next_step_switch', 'account', false, 'app'], ['next_step_switch', 'account', true, 'app']]);
});

test('project switch: only the creator reads or changes it; another account gets 404 and nothing changes', async () => {
    assert.deepEqual(await (await call('GET', `/api/suggestions/projects/${P1}`)).json(), { enabled: true, accountEnabled: true, available: true });
    assert.equal((await call('PUT', `/api/suggestions/projects/${P1}`, { enabled: false })).status, 200);
    assert.equal(projects[P1].suggestions_enabled, false);
    assert.equal((await call('GET', `/api/suggestions/projects/${P2}`)).status, 404);
    assert.equal((await call('PUT', `/api/suggestions/projects/${P2}`, { enabled: false })).status, 404);
    assert.equal(projects[P2].suggestions_enabled, true);
    assert.equal((await call('GET', '/api/suggestions/projects/not-a-uuid')).status, 404);
    assert.equal((await call('PUT', `/api/suggestions/projects/${P1}`, {})).status, 400);
    assert.equal((await call('GET', `/api/suggestions/projects/${P1}`, undefined, false)).status, 401);
});

test('before the migration: reads say available:false and on; writes say 503, nothing breaks', async () => {
    missingColumns = true;
    assert.deepEqual(await (await call('GET', '/api/suggestions/settings')).json(), { enabled: true, available: false });
    assert.equal((await call('PUT', '/api/suggestions/settings', { enabled: false })).status, 503);
    assert.equal((await call('PUT', `/api/suggestions/projects/${P1}`, { enabled: false })).status, 503);
    assert.equal((await (await call('GET', `/api/suggestions/projects/${P1}`)).json()).available, false);
});

test('one-click unsubscribe: a signed link (GET from the body or POST from a mail program) switches the account off with no login; it touches only that person', async () => {
    const t = tok({ scope: 'all', userId: ME });
    const r = await call('POST', `/api/suggestions/unsubscribe?t=${t}`, undefined, false);
    assert.equal(r.status, 200); assert.match(await r.text(), /Suggestions are off/);
    assert.equal(users[ME].suggestion_notifications_enabled, false); assert.equal(users[OTHER].suggestion_notifications_enabled, true);
    users[ME].suggestion_notifications_enabled = true;
    assert.equal((await call('GET', `/api/suggestions/unsubscribe?t=${t}`, undefined, false)).status, 200);
    assert.equal(users[ME].suggestion_notifications_enabled, false, 'idempotent and works by GET');
    assert.deepEqual(emitted.at(-1)[1].props, { scope: 'account', enabled: false, switch_via: 'email_link', source: 'api' });
});

test('stop-project link: switches that project off only; a token for another scope or another person\'s project does nothing', async () => {
    const r = await call('GET', `/api/suggestions/stop-project?t=${tok({ scope: 'proj', userId: ME, projectId: P1 })}`, undefined, false);
    assert.equal(r.status, 200); assert.equal(projects[P1].suggestions_enabled, false); assert.equal(users[ME].suggestion_notifications_enabled, true);
    assert.equal((await call('GET', `/api/suggestions/stop-project?t=${tok({ scope: 'proj', userId: ME, projectId: P2 })}`, undefined, false)).status, 404);
    assert.equal(projects[P2].suggestions_enabled, true, 'a signed token for a project the person does not own changes nothing');
    assert.equal((await call('GET', `/api/suggestions/unsubscribe?t=${tok({ scope: 'proj', userId: ME, projectId: P1 })}`, undefined, false)).status, 400, 'wrong scope');
    assert.equal((await call('GET', `/api/suggestions/stop-project?t=${tok({ scope: 'all', userId: ME })}`, undefined, false)).status, 400);
    const push = await call('POST', `/api/suggestions/stop-project?via=push&t=${tok({ scope: 'proj', userId: ME, projectId: P1 })}`, undefined, false);
    assert.equal(push.status, 200); assert.equal(emitted.at(-1)[1].props.switch_via, 'push_action');
});

test('tampered, expired, missing and unconfigured tokens change nothing', async () => {
    const t = tok({ scope: 'all', userId: ME });
    const [b, s] = t.split('.');
    const forged = `${Buffer.from(JSON.stringify({ v: 1, s: 'all', u: OTHER, exp: 4102444800 })).toString('base64url')}.${s}`;
    for (const bad of [forged, `${b}.AAAA`, '', 'x', `${t}x`]) {
        const r = await call('GET', `/api/suggestions/unsubscribe?t=${encodeURIComponent(bad)}`, undefined, false);
        assert.ok([400].includes(r.status), `${r.status} for ${bad.slice(0, 12)}`);
    }
    assert.equal((await call('GET', '/api/suggestions/unsubscribe', undefined, false)).status, 400);
    assert.equal(users[OTHER].suggestion_notifications_enabled, true); assert.equal(users[ME].suggestion_notifications_enabled, true);
    clock += 366 * 86400_000;
    const late = await call('GET', `/api/suggestions/unsubscribe?t=${t}`, undefined, false);
    assert.equal(late.status, 410); assert.match(await late.text(), /expired/); assert.equal(users[ME].suggestion_notifications_enabled, true);
    assert.equal(emitted.length, 0);
});

test('no secret configured: the stop links answer 503 and change nothing', async () => {
    const prefs = createSuggestionPrefs({ client: supabase, ttlMs: 0 });
    const app = express(); app.use(express.json());
    app.use('/api/suggestions', createSuggestionsRouter({ verifyUser: async () => null, client: supabase, prefs, events: { emit() {} }, now: () => clock, env: {} }));
    const s2 = await listen(app);
    try {
        assert.equal((await fetch(`${s2.base}/api/suggestions/unsubscribe?t=${tok({ scope: 'all', userId: ME })}`)).status, 503);
        assert.equal(users[ME].suggestion_notifications_enabled, true);
    } finally { await s2.close(); }
});

test('open record: the signed token marks the first tap only, with no login; a second tap, another person\'s notification or a stop token records nothing', async () => {
    const open = tok({ scope: 'open', userId: ME, projectId: P1, notificationId: N1 });
    assert.deepEqual(await (await call('POST', '/api/suggestions/opened', { t: open }, false)).json(), { success: true, recorded: true, ideas: ['dark_mode', 'chart', 'sound'] });
    assert.ok(log[N1].opened_at);
    assert.deepEqual(emitted.at(-1), ['next_step_notification_opened', { userId: ME, props: { channel: 'email', source: 'api' } }]);
    const again = await (await call('POST', '/api/suggestions/opened', { t: open }, false)).json();
    assert.equal(again.recorded, false); assert.deepEqual(again.ideas, ['dark_mode', 'chart', 'sound'], 'a reload still gets the ideas'); assert.equal(emitted.filter(([e]) => e === 'next_step_notification_opened').length, 1);
    log[N1].opened_at = null;
    assert.equal((await call('POST', '/api/suggestions/opened', { t: tok({ scope: 'open', userId: OTHER, projectId: P1, notificationId: N1 }) }, false)).status === 200, true);
    assert.equal(log[N1].opened_at, null, 'a token for another person does not match the row');
    assert.equal((await call('POST', '/api/suggestions/opened', { t: tok({ scope: 'all', userId: ME }) }, false)).status, 400);
    assert.equal((await call('POST', '/api/suggestions/opened', { t: 'junk' }, false)).status, 400);
});

test('the event rows hold no words, ids of notifications or addresses', async () => {
    await call('PUT', '/api/suggestions/settings', { enabled: false });
    await call('POST', '/api/suggestions/opened', { t: tok({ scope: 'open', userId: ME, projectId: P1, notificationId: N1 }) }, false);
    const { buildRow } = await import('../../lib/appEvents.js');
    for (const [e, o] of emitted) { const row = buildRow({ event: e, userId: o.userId, props: o.props }); assert.ok(row, e); assert.doesNotMatch(JSON.stringify(row), /@|00000000-0000/); }
});

test('open record: with the account or the app switch off the ideas come back empty (the tap is still recorded)', async () => {
    const open = tok({ scope: 'open', userId: ME, projectId: P1, notificationId: N1 });
    projects[P1].suggestions_enabled = false;
    const r = await (await call('POST', '/api/suggestions/opened', { t: open }, false)).json();
    assert.deepEqual([r.recorded, r.ideas], [true, []]);
    projects[P1].suggestions_enabled = true; users[ME].suggestion_notifications_enabled = false;
    assert.deepEqual((await (await call('POST', '/api/suggestions/opened', { t: open }, false)).json()).ideas, []);
    users[ME].suggestion_notifications_enabled = true;
    assert.deepEqual((await (await call('POST', '/api/suggestions/opened', { t: open }, false)).json()).ideas, ['dark_mode', 'chart', 'sound']);
    // a token whose project is not the notification's project gets no ideas
    const mismatch = tok({ scope: 'open', userId: ME, projectId: P2, notificationId: N1 });
    assert.deepEqual((await (await call('POST', '/api/suggestions/opened', { t: mismatch }, false)).json()).ideas, []);
});
