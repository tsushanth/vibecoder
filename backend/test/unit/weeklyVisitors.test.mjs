import test from 'node:test';
import assert from 'node:assert/strict';
import { planVisitors, deliverVisitors, buildVisitorsEmail, visitorsWordingHash, visitorsGates, tallyVisits, changeLine, visitorsDedupeKey, VISITORS_WORDING, KIND } from '../../scripts/lib/nextStepNotify/weeklyVisitors.mjs';
import { wordingHash, APPROVED_WORDING_HASH } from '../../scripts/lib/nextStepNotify/wording.mjs';
import { planRun } from '../../scripts/lib/nextStepNotify/plan.mjs';
import { main } from '../../scripts/next-step-notify.mjs';
import { makeStore, project, emailUser, NOW, iso, H, D, pid } from '../helpers/notifyStore.mjs';

const day = (ago) => new Date(NOW - ago * D).toISOString().slice(0, 10);
const v = (n, ago, visits) => ({ project_id: pid(n), day: day(ago), visits });
const run = (store, o = {}) => planVisitors({ store, now: NOW, respectWindow: false, ...o });
const one = (res, user) => res.decisions.find((d) => d.userId === user);
const row = (user, ago, extra = {}) => ({ id: `r${Math.random()}`, user_id: user, project_id: pid(1), idea_ids: [], channel: 'email', status: 'sent', created_at: iso(ago), opened_at: null, ...extra });
const SECRET = { NEXT_STEPS_TOKEN_SECRET: 'x'.repeat(40), NEXT_STEPS_POSTAL_ADDRESS: '1 Main St' };

test('the existing next-step wording fingerprint is unchanged by the new message type', () => {
    assert.equal(wordingHash(), APPROVED_WORDING_HASH); // the next-step text approved 2026-12-16
    assert.notEqual(visitorsWordingHash(), wordingHash());
    assert.match(visitorsWordingHash(), /^[0-9a-f]{16}$/);
});

test('tally: last 7 UTC days vs the 7 before, per creator, apps with the switch off left out', () => {
    const projects = new Map([[pid(1), { id: pid(1), creator_id: 'u1', title: 'A' }], [pid(2), { id: pid(2), creator_id: 'u1', title: 'B', suggestions_enabled: false }]]);
    const t = tallyVisits([v(1, 0, 2), v(1, 6, 3), v(1, 7, 4), v(1, 13, 1), v(1, 14, 50), v(2, 1, 9)], projects, NOW).get('u1');
    assert.equal(t.total, 5); assert.equal(t.previous, 5); assert.equal(t.apps.size, 1);
});

test('eligible: visits in the last 7 days and a usable email -> one summary naming the most visited apps first', async () => {
    const store = makeStore({ projects: [project(1, 'u1'), project(2, 'u1'), project(3, 'u2')], users: { u1: emailUser(1), u2: emailUser(2) }, visits: [v(1, 1, 2), v(2, 2, 5), v(1, 9, 3)] });
    const r = await run(store);
    const d = one(r, 'u1');
    assert.equal(d.decision, 'send'); assert.equal(d.kind, KIND); assert.equal(d.total, 7); assert.equal(d.previous, 3);
    assert.deepEqual(d.apps.map((a) => a.projectId), [pid(2), pid(1)]); assert.equal(d.projectId, pid(2));
    assert.equal(d.dedupeKey, visitorsDedupeKey('u1', NOW));
    assert.equal(one(r, 'u2'), undefined); // no visits at all: not even a candidate
});

test('no visits in the last 7 days (only the week before) -> no summary', async () => {
    const store = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, visits: [v(1, 8, 4)] });
    assert.equal(one(await run(store), 'u1').reason, 'no_visits');
});

test('switches: account off -> nothing; app switch off -> that app is not counted', async () => {
    const off = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1, { suggestion_notifications_enabled: false }) }, visits: [v(1, 1, 3)] });
    assert.equal(one(await run(off), 'u1').reason, 'account_off');
    const appOff = makeStore({ projects: [project(1, 'u1', { suggestions_enabled: false })], users: { u1: emailUser(1) }, visits: [v(1, 1, 3)] });
    assert.equal(one(await run(appOff), 'u1'), undefined); // not counted at all, so not a candidate
});

test('caps: one summary per 7 days; none within 20 hours of a next-step notice; a failed attempt does not count', async () => {
    const mk = (log, o) => makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, visits: [v(1, 1, 3)], log, ...o });
    assert.equal(one(await run(mk([row('u1', 6 * D, { kind: KIND })])), 'u1').reason, 'weekly_cap');
    assert.equal(one(await run(mk([row('u1', 8 * D, { kind: KIND })])), 'u1').decision, 'send');
    assert.equal(one(await run(mk([row('u1', 1 * D, { kind: KIND, status: 'failed' })])), 'u1').decision, 'send');
    assert.equal(one(await run(mk([row('u1', 3 * H, { kind: 'next_step' })])), 'u1').reason, 'same_day');
    assert.equal(one(await run(mk([row('u1', 3 * H)])), 'u1').reason, 'same_day'); // rows from before the kind column are next-step notices
    assert.equal(one(await run(mk([row('u1', 21 * H, { kind: 'next_step' })])), 'u1').decision, 'send');
    assert.equal(one(await run(mk([]), { excludeUsers: new Set(['u1']) }), 'u1').reason, 'same_day');
});

test('next-step plan: a summary does not use up its weekly cap, but blocks the same day', async () => {
    const mk = (log) => makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, log });
    const r1 = await planRun({ store: mk([row('u1', 3 * H, { kind: KIND })]), now: NOW, respectWindow: false });
    assert.equal(r1.decisions[0].reason, 'same_day');
    const r2 = await planRun({ store: mk([row('u1', 2 * D, { kind: KIND })]), now: NOW, respectWindow: false });
    assert.equal(r2.decisions[0].decision, 'send');
});

test('channels: no iPhone push; Android push only from WEEKLY_VISITORS_PUSH_MIN_VERSION, otherwise email; suppressed email skipped', async () => {
    const androidUser = emailUser(1, { fcm_token: 'tok' });
    const regs = { u1: { enabled: true, version: '2.7.18' } };
    const base = { projects: [project(1, 'u1')], users: { u1: androidUser }, regs, visits: [v(1, 1, 3)] };
    assert.equal(one(await run(makeStore({ ...base, apns: { u1: 'apns' } })), 'u1').pushKind, 'email');
    assert.equal(one(await run(makeStore(base), { pushMinVersion: '2.7.18' }), 'u1').pushKind, 'push_android');
    assert.equal(one(await run(makeStore(base), { isSuppressed: () => true }), 'u1').reason, 'suppressed');
});

test('limits: per-run limit and the daily cap', async () => {
    const projects = [1, 2, 3].map((n) => project(n, `u${n}`));
    const users = { u1: emailUser(1), u2: emailUser(2), u3: emailUser(3) };
    const store = makeStore({ projects, users, visits: [v(1, 1, 9), v(2, 1, 5), v(3, 1, 1)] });
    const r = await run(store, { policy: { capDays: 7, sameDayHours: 20, minVisits: 1, maxApps: 3, dailyCap: 40, perRunLimit: 2, windowHours: 2 } });
    assert.deepEqual(r.decisions.filter((d) => d.decision === 'send').map((d) => d.userId), ['u1', 'u2']);
    assert.equal(one(r, 'u3').reason, 'run_limit');
    const capped = await run(store, { alreadyToday: 40 });
    assert.ok(capped.decisions.every((d) => d.reason === 'daily_cap'));
});

test('wording: counts, change vs the week before, titles escaped, one-click unsubscribe only', () => {
    assert.equal(changeLine(7, 3), '4 more than the week before.');
    assert.equal(changeLine(2, 5), '3 fewer than the week before.');
    assert.equal(changeLine(4, 4), 'The same as the week before.');
    const m = buildVisitorsEmail({ total: 7, previous: 3, apps: [{ title: '<b>Quiz</b>', visits: 5 }, { title: 'Snake', visits: 2 }], openUrl: 'https://vibebuild.cc/project/x', stopAllUrl: 'https://api/stop', postalAddress: '1 Main St' });
    assert.equal(m.subject, 'b Quiz /b: 7 visits this week'); // angle brackets never reach a subject line
    assert.match(m.text, /- <b>Quiz<\/b>: 5 visits/); assert.match(m.html, /&lt;b&gt;Quiz&lt;\/b&gt;: 5 visits/);
    assert.match(m.text, /4 more than the week before/); assert.match(m.text, /1 Main St/);
    assert.equal(VISITORS_WORDING.emailSubject(1), 'Your apps: 1 visit this week');
    assert.equal(VISITORS_WORDING.emailSubject(12, 'Snake Arcade'), 'Snake Arcade: 12 visits this week');
    const schemaOk = { kindColumn: true }; const ok = visitorsWordingHash();
    const start = '2026-12-17T17:00:00Z';
    assert.match(visitorsGates({ env: { WEEKLY_VISITORS_ENABLED: start, WEEKLY_VISITORS_WORDING_OK: ok }, schema: schemaOk, sentToday: 0, now: Date.parse(start) - 1 })[0], /starts sending at 2026-12-17T17:00:00/);
    assert.deepEqual(visitorsGates({ env: { WEEKLY_VISITORS_ENABLED: start, WEEKLY_VISITORS_WORDING_OK: ok }, schema: schemaOk, sentToday: 0, now: Date.parse(start) }), []);
});

test('deliver: log row first with kind and a weekly key; a second run the same week sends nothing', async () => {
    const store = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, visits: [v(1, 1, 3)] });
    const mails = [];
    const senders = { email: async (m) => { mails.push(m); return { ok: true }; } };
    const d = one(await run(store), 'u1');
    const r = await deliverVisitors({ decision: d, contact: { email: 'person1@mail.test' }, store, senders, now: NOW, env: SECRET });
    assert.equal(r.status, 'sent'); assert.equal(store.inserts[0].kind, KIND); assert.deepEqual(store.inserts[0].idea_ids, []);
    assert.equal(mails.length, 1); assert.match(mails[0].headers['List-Unsubscribe'], /unsubscribe\?t=/); assert.match(mails[0].text, /utm_source=weeklyvisits/);
    assert.equal((await deliverVisitors({ decision: d, contact: { email: 'x@mail.test' }, store, senders, now: NOW, env: SECRET })).status, 'duplicate');
    assert.equal(mails.length, 1);
});

test('gates: off by default; open only with the switch, its own fingerprint and the kind migration', () => {
    const schema = { kindColumn: true };
    assert.equal(visitorsGates({ env: {}, schema, sentToday: 0 }).length, 2);
    assert.deepEqual(visitorsGates({ env: { WEEKLY_VISITORS_ENABLED: 'true', WEEKLY_VISITORS_WORDING_OK: visitorsWordingHash() }, schema, sentToday: 0 }), []);
    assert.equal(visitorsGates({ env: { WEEKLY_VISITORS_ENABLED: 'true', WEEKLY_VISITORS_WORDING_OK: wordingHash() }, schema, sentToday: 0 }).length, 1);
    assert.equal(visitorsGates({ env: { WEEKLY_VISITORS_ENABLED: 'true', WEEKLY_VISITORS_WORDING_OK: visitorsWordingHash() }, schema: { kindColumn: false }, sentToday: 0 }).length, 1);
});

// main() uses the real clock: visits are dated from today.
const yesterday = () => new Date(Date.now() - D).toISOString().slice(0, 10);
const jobStore = (o) => Object.assign(makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, visits: [{ project_id: pid(1), day: yesterday(), visits: 3 }], ...o }), { schema: async () => ({ userColumn: true, projectColumn: true, logTable: true, kindColumn: true }) });

test('job dry run shows the summary; --visitors-wording prints its fingerprint', async () => {
    const lines = []; const out = (l) => lines.push(l);
    assert.equal(await main(['--any-hour'], { RESEND_API_KEY: 'test' }, out, { store: jobStore({ active: ['u1'] }) }), 0); // active: no next-step notice for u1
    assert.ok(lines.some((l) => /weekly visitor summary .*would be sent now 1/.test(l)));
    const both = []; await main(['--any-hour'], { RESEND_API_KEY: 'test' }, (l) => both.push(l), { store: jobStore() }); // next-step notice planned -> summary waits
    assert.ok(both.some((l) => /would be notified now: 1/.test(l)) && both.some((l) => /weekly visitor summary .*would be sent now 0/.test(l)));
    const fp = []; await main(['--visitors-wording'], {}, (l) => fp.push(l), { store: jobStore() });
    assert.deepEqual(fp, [visitorsWordingHash()]);
});

test('job send: with only the summary gates closed the next-step send is unchanged; with only the next-step gates closed only the summary sends', async () => {
    const dir = `/tmp/wv-test-${process.pid}-${Math.random()}`;
    const common = { ...SECRET, NEXT_STEPS_NOTIFY_DIR: dir };
    const nsOpen = { NEXT_STEPS_NOTIFY_ENABLED: 'true', NEXT_STEPS_WORDING_OK: wordingHash() };
    const wvOpen = { WEEKLY_VISITORS_ENABLED: 'true', WEEKLY_VISITORS_WORDING_OK: visitorsWordingHash() };
    const sent = [];
    const deps = (store) => ({ store, senders: { email: async (m) => { sent.push(m.subject); return { ok: true }; }, fcm: async () => ({ outcome: 'sent' }), apns: async () => {} }, sleep: async () => {} });
    const argv = ['--send', '--any-hour', '--suppression-hashes', '/dev/null'];
    // the suppression file is empty, so it does not count as loaded: closed for both -> exit 3 and nothing sent
    assert.equal(await main(argv, { ...common, ...nsOpen, ...wvOpen }, () => {}, deps(jobStore())), 3);
    assert.equal(sent.length, 0);
    const fs = await import('node:fs');
    const hashes = `${dir}-hashes.txt`; fs.writeFileSync(hashes, 'a'.repeat(20));
    const argv2 = ['--send', '--any-hour', '--suppression-hashes', hashes];
    // next-step open, summary closed: the next-step notice goes out, no summary
    const s1 = jobStore();
    assert.equal(await main(argv2, { ...common, ...nsOpen }, () => {}, deps(s1)), 0);
    assert.deepEqual(sent, ['Ideas for your app']);
    assert.ok(s1.inserts.every((r) => r.kind === undefined));
    // summary open, next-step closed: only the summary
    sent.length = 0;
    const s2 = jobStore();
    assert.equal(await main(argv2, { ...common, ...wvOpen }, () => {}, deps(s2)), 0);
    assert.deepEqual(sent, ['App 01: 3 visits this week']);
    // both open: the next-step notice goes out and the summary waits (same day)
    sent.length = 0;
    const s3 = jobStore();
    assert.equal(await main(argv2, { ...common, ...nsOpen, ...wvOpen }, () => {}, deps(s3)), 0);
    assert.deepEqual(sent, ['Ideas for your app']);
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(hashes, { force: true });
});
