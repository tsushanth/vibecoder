import '../helpers/env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTweakReminder, reminderMode } from '../../lib/tweakReminder.js';
import { makeBuilder } from '../helpers/supabaseStub.mjs';

const H = 3600_000;
const NOW = Date.parse('2026-12-03T12:00:00Z');
const iso = (hoursAgo) => new Date(NOW - hoursAgo * H).toISOString();
const quiet = { warn() {}, log() {}, error() {} };

// One fake database: app_events rows and ready projects. Handles the exact filters the sweep uses.
function fixture({ rows, projects = [{ id: 'proj-1' }] }) {
    const handler = (q) => {
        const f = (name, col) => q.filters.find((x) => x[0] === name && x[1] === col)?.[2];
        if (q.table === 'projects') return { data: projects, error: null };
        if (q.table !== 'app_events') return { data: [], error: null };
        let r = rows.filter((x) => (f('eq', 'event') ? x.event === f('eq', 'event') : true));
        const inEv = q.filters.find((x) => x[0] === 'in' && x[1] === 'event')?.[2];
        if (inEv) r = rows.filter((x) => inEv.includes(x.event));
        const uid = f('eq', 'user_id'); if (uid) r = r.filter((x) => x.user_id === uid);
        const kind = f('eq', 'props->>push_kind'); if (kind) r = r.filter((x) => x.props?.push_kind === kind);
        const gte = f('gte', 'created_at'); if (gte) r = r.filter((x) => x.created_at >= gte);
        const lte = f('lte', 'created_at'); if (lte) r = r.filter((x) => x.created_at <= lte);
        r = [...r].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
        if (q.filters.some((x) => x[0] === 'select' && x[2]?.head)) return { count: r.length, data: null, error: null };
        return { data: r, error: null };
    };
    return { from: (t) => makeBuilder(t, handler) };
}
const first = (u, h) => ({ user_id: u, event: 'first_build_completed', created_at: iso(h), props: {} });
const reg = (u, enabled) => ({ user_id: u, event: 'push_token_registered', created_at: iso(30), props: enabled === undefined ? {} : { notifications_enabled: enabled } });

function run(rows, extra = {}) {
    const sent = [];
    const send = async (...a) => { sent.push(a); return 'sent'; };
    const reminder = createTweakReminder({ client: fixture({ rows }), send, now: () => NOW, log: quiet, ...extra });
    return { reminder, sent };
}

test('sends one data-only Android notice to a person whose first build was 23-47 h ago, who has not tweaked and allows notifications', async () => {
    const { reminder, sent } = run([first('u1', 26), reg('u1', true)]);
    const out = await reminder.sweep();
    assert.equal(out.sent, 1); assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 'u1');
    assert.deepEqual(sent[0][3], { kind: 'tweak_reminder', projectId: 'proj-1' });
    assert.deepEqual(sent[0][4], { androidOnly: true, dataOnly: true });
    assert.equal((await reminder.sweep()).sent, 0, 'never twice from the same process');
});

test('does not send: too early, too late, already tweaked, already reminded, notifications off or not reported', async () => {
    const rows = [
        first('early', 10), reg('early', true),
        first('late', 60), reg('late', true),
        first('tweaked', 30), reg('tweaked', true), { user_id: 'tweaked', event: 'tweak_started', created_at: iso(20), props: {} },
        first('submitted', 30), reg('submitted', true), { user_id: 'submitted', event: 'tweak_submitted', created_at: iso(20), props: {} },
        first('reminded', 30), reg('reminded', true), { user_id: 'reminded', event: 'push_result', created_at: iso(5), props: { push_kind: 'tweak_reminder' } },
        first('off', 30), reg('off', false),
        first('old-app', 30), reg('old-app', undefined),
        first('no-token-event', 30),
    ];
    const { reminder, sent } = run(rows);
    const out = await reminder.sweep();
    assert.equal(sent.length, 0); assert.equal(out.sent, 0);
});

test('a ready-build push result of another kind does not count as the reminder; a tweak made BEFORE the first build is irrelevant', async () => {
    const rows = [first('u2', 30), reg('u2', true), { user_id: 'u2', event: 'push_result', created_at: iso(29), props: { push_kind: 'build_ready' } }, { user_id: 'u2', event: 'tweak_started', created_at: iso(40), props: {} }];
    const { sent } = run(rows); await run(rows).reminder.sweep();
    const r = run(rows); await r.reminder.sweep(); assert.equal(r.sent.length, 1); void sent;
});

test('the kill switch and a missing client send nothing and read nothing', async () => {
    const rows = [first('u3', 30), reg('u3', true)];
    const off = run(rows, { mode: () => 'off' }); assert.equal((await off.reminder.sweep()).skipped, 'off'); assert.equal(off.sent.length, 0);
    assert.equal(reminderMode({ TWEAK_REMINDER_MODE: 'OFF' }), 'off'); assert.equal(reminderMode({}), 'on'); assert.equal(reminderMode({ TWEAK_REMINDER_MODE: 'on' }), 'on');
    const noClient = createTweakReminder({ client: null, send: async () => 'sent', now: () => NOW, log: quiet });
    assert.deepEqual(await noClient.sweep(), { checked: 0, sent: 0, skipped: undefined });
});

test('a failing send for one person does not stop the others; at most 25 sends per sweep; a database error is swallowed', async () => {
    const rows = []; for (let i = 0; i < 30; i++) rows.push(first(`m${i}`, 30), reg(`m${i}`, true));
    const sent = []; let n = 0;
    const send = async (u) => { sent.push(u); if (n++ === 0) throw new Error('boom'); return 'sent'; };
    const reminder = createTweakReminder({ client: fixture({ rows }), send, now: () => NOW, log: quiet });
    const out = await reminder.sweep();
    assert.equal(out.sent, 25, 'stops at the cap of successful sends'); assert.ok(sent.length >= 26);
    const broken = createTweakReminder({ client: { from: () => { throw new Error('down'); } }, send: async () => 'sent', now: () => NOW, log: quiet });
    assert.equal((await broken.sweep()).sent, 0);
});
