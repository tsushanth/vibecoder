import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POLICY, DEFAULT_PUSH_MIN_VERSION, sendWindow, isNight, channelFor, ignoredStreak, versionAtLeast, usualHourUtc, insideWindow, dedupeKey, emailUsable } from '../../scripts/lib/nextStepNotify/policy.mjs';
import { planRun, simulate, ideasForBundle } from '../../scripts/lib/nextStepNotify/plan.mjs';
import { makeStore, project, emailUser, NOW, iso, H, D, GAME_ZIP, FULL_ZIP, pid } from '../helpers/notifyStore.mjs';

const run = (store, o = {}) => planRun({ store, now: NOW, respectWindow: false, ...o });
const one = (res, user) => res.decisions.find((d) => d.userId === user);
const sentRow = (user, project_id, ago, extra = {}) => ({ id: `r${Math.random()}`, user_id: user, project_id, idea_ids: ['dark_mode'], channel: 'email', status: 'sent', created_at: iso(ago), opened_at: null, ...extra });

test('eligible: a project that finished a build in the last 90 days, an owner not active in 24 h, an usable email -> one notification with ideas from the files', async () => {
    const store = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) } });
    const r = await run(store);
    const d = one(r, 'u1');
    assert.equal(d.decision, 'send'); assert.equal(d.channel, 'email'); assert.equal(d.pushKind, 'email');
    assert.ok(d.ideas.length >= 1 && d.ideas.length <= 3);
    assert.deepEqual(Object.keys(d.ideas[0]).sort(), ['id', 'label', 'prompt']);
    assert.equal(d.dedupeKey, dedupeKey(pid(1), NOW));
    assert.equal(r.channels.email, 1);
});

test('90-day window: a project last finished 91 days ago is not eligible, 89 is', async () => {
    const store = makeStore({ projects: [project(1, 'old', { updated_at: iso(91 * D) }), project(2, 'new', { updated_at: iso(89 * D) })], users: { old: emailUser(1), new: emailUser(2) } });
    const r = await run(store);
    assert.equal(one(r, 'old'), undefined); assert.equal(one(r, 'new').decision, 'send');
});

test('a failed or still-building project is never a candidate', async () => {
    const store = makeStore({ projects: [project(1, 'u1', { status: 'failed' })], users: { u1: emailUser(1) } });
    assert.equal((await run(store)).decisions.length, 0);
});

test('active in the last 24 hours -> skipped; the simulation ignores activity after day one', async () => {
    const store = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, active: ['u1'] });
    assert.equal(one(await run(store), 'u1').reason, 'recently_active');
    assert.equal(one(await run(store, { ignoreActivity: true }), 'u1').decision, 'send');
});

test('account switch off -> nothing for any of their projects; project switch off -> that project only', async () => {
    const off = makeStore({ projects: [project(1, 'u1'), project(2, 'u1')], users: { u1: emailUser(1, { suggestion_notifications_enabled: false }) } });
    const r = await run(off);
    assert.equal(r.decisions.length, 1); assert.equal(r.decisions[0].reason, 'account_off');
    const proj = makeStore({ projects: [project(1, 'u1', { updated_at: iso(1 * D), suggestions_enabled: false }), project(2, 'u1', { updated_at: iso(5 * D) })], users: { u1: emailUser(1) } });
    const r2 = await run(proj);
    assert.equal(one(r2, 'u1').projectId, pid(2)); assert.equal(r2.projects.project_off, 1);
    const allOff = makeStore({ projects: [project(1, 'u1', { suggestions_enabled: false })], users: { u1: emailUser(1) } });
    assert.equal(one(await run(allOff), 'u1').reason, 'project_off');
});

test('caps: one per person per 7 days, one per project per 14 days (failed attempts do not count)', async () => {
    const mk = (rows) => makeStore({ projects: [project(1, 'u1', { updated_at: iso(2 * D) }), project(2, 'u1', { updated_at: iso(3 * D) })], users: { u1: emailUser(1) }, log: rows });
    assert.equal(one(await run(mk([sentRow('u1', pid(2), 6 * D + 23 * H)])), 'u1').reason, 'weekly_cap');
    // 8 days ago for project 1: the person is free again, but project 1 is still inside its 14 days, so project 2 is taken
    const r = await run(mk([sentRow('u1', pid(1), 8 * D, { opened_at: iso(8 * D) })]));
    assert.equal(one(r, 'u1').projectId, pid(2)); assert.equal(r.projects.project_cap, 1);
    assert.equal(one(await run(mk([sentRow('u1', pid(1), 15 * D, { opened_at: iso(15 * D) })])), 'u1').projectId, pid(1));
    assert.equal(one(await run(mk([sentRow('u1', pid(1), 1 * D, { status: 'failed' })])), 'u1').decision, 'send');
    assert.equal(one(await run(mk([sentRow('u1', pid(1), 1 * H, { status: 'pending' })])), 'u1').reason, 'weekly_cap');
});

test('streak: 3 ignored in a row stop the PERSON (any app, owner rule 2026-12-16); an open resets it; the per-app stop still holds on its own', async () => {
    const three = [sentRow('u1', pid(1), 60 * D), sentRow('u1', pid(1), 40 * D), sentRow('u1', pid(1), 20 * D)];
    const s1 = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, log: three });
    assert.equal(one(await run(s1), 'u1').reason, 'user_streak_stop');
    const mixed = [sentRow('u1', pid(1), 60 * D), sentRow('u1', pid(2), 40 * D), sentRow('u1', pid(1), 20 * D)];
    const s2 = makeStore({ projects: [project(1, 'u1', { updated_at: iso(1 * D) }), project(2, 'u1', { updated_at: iso(2 * D) })], users: { u1: emailUser(1) }, log: mixed });
    assert.equal(one(await run(s2), 'u1').reason, 'user_streak_stop', 'ignored across different apps still counts');
    const reset = [sentRow('u1', pid(1), 60 * D), sentRow('u1', pid(1), 40 * D, { opened_at: iso(39 * D) }), sentRow('u1', pid(1), 20 * D)];
    assert.equal(ignoredStreak(reset), 1);
    assert.equal(one(await run(makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, log: reset })), 'u1').decision, 'send');
    const loose = { ...DEFAULT_POLICY, userStreakStop: 99 };
    const s3 = makeStore({ projects: [project(1, 'u1', { updated_at: iso(1 * D) }), project(2, 'u1', { updated_at: iso(2 * D) })], users: { u1: emailUser(1) }, log: three });
    const r = await run(s3, { policy: loose });
    assert.equal(one(r, 'u1').projectId, pid(2)); assert.equal(r.projects.streak_stop, 1);
    assert.equal(ignoredStreak([{ status: 'sent', created_at: iso(3), opened_at: null }, { status: 'sent', created_at: iso(2), opened_at: null }, { status: 'failed', created_at: iso(1), opened_at: null }]), 2);
});

test('night: with a known time zone nothing goes out between 21:00 and 08:00 local; unknown zone falls back to the usual-hours window', async () => {
    // NOW is 15:00 UTC: 07:00 in Los Angeles (night), 16:00 in Berlin (day), 00:00 in Tokyo (night)
    const store = makeStore({ projects: [project(1, 'la'), project(2, 'be'), project(3, 'tk'), project(4, 'xx')], users: { la: emailUser(1), be: emailUser(2), tk: emailUser(3), xx: emailUser(4) } });
    store.prefs = async () => new Map([['la', { tz: 'America/Los_Angeles' }], ['be', { tz: 'Europe/Berlin', lang: 'de' }], ['tk', { tz: 'Asia/Tokyo' }], ['xx', { tz: 'Not/AZone' }]]);
    const r = await run(store);
    assert.equal(one(r, 'la').reason, 'night'); assert.equal(one(r, 'tk').reason, 'night');
    assert.equal(one(r, 'be').decision, 'send'); assert.equal(one(r, 'be').lang, 'de');
    assert.equal(one(r, 'xx').decision, 'send', 'an invalid zone is treated as unknown');
    assert.equal(isNight(NOW, 'Europe/Berlin'), false); assert.equal(isNight(Date.parse('2026-12-10T20:30:00Z'), 'Europe/Berlin'), true); assert.equal(isNight(NOW, undefined), false);
});

test('start time: NEXT_STEPS_NOTIFY_ENABLED "true" opens now, an ISO time opens only from then, anything else stays closed', () => {
    const at = Date.parse('2026-12-17T17:00:00Z');
    assert.deepEqual(sendWindow('true', 0), { allowed: true, startsAt: null });
    assert.deepEqual(sendWindow('2026-12-17T17:00:00Z', at - 1), { allowed: false, startsAt: at });
    assert.deepEqual(sendWindow('2026-12-17T17:00:00Z', at), { allowed: true, startsAt: at });
    assert.equal(sendWindow('2026-12-17T09:00:00-08:00', at).allowed, true);
    for (const v of [undefined, '', 'off', 'yes', 'dry', '2026-12-17', 'tomorrow']) assert.equal(sendWindow(v, at + 1e9).allowed, false, String(v));
});

test('email off (no RESEND_API_KEY): people reachable only by email are skipped as email_off; android push still goes', async () => {
    const store = makeStore({ projects: [project(1, 'u1'), project(2, 'u2')], users: { u1: emailUser(1), u2: emailUser(2, { fcm_token: 'f' }) }, regs: { u2: { enabled: true, version: '2.7.17' } } });
    const r = await run(store, { emailEnabled: false, pushMinVersion: DEFAULT_PUSH_MIN_VERSION });
    assert.equal(one(r, 'u1').reason, 'email_off'); assert.equal(one(r, 'u2').pushKind, 'push_android');
    assert.equal(DEFAULT_PUSH_MIN_VERSION, '2.7.17');
});

test('ideas already sent for the project are not offered again; nothing left -> skipped as no_ideas', async () => {
    const first = (await run(makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) } }))).decisions[0].ideas.map((i) => i.id);
    const store = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, log: [sentRow('u1', pid(1), 30 * D, { idea_ids: first })] });
    const again = one(await run(store), 'u1');
    assert.equal(again.decision, 'send');
    assert.ok(again.ideas.every((i) => !first.includes(i.id)), 'no repeat');
    const full = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, bundles: { [pid(1)]: { bundle: FULL_ZIP, initial_prompt: 'a page' } } });
    assert.equal(one(await run(full), 'u1').reason, 'no_ideas');
    const rotten = makeStore({ projects: [project(1, 'u1')], users: { u1: emailUser(1) }, bundles: { [pid(1)]: { bundle: 'not a zip', initial_prompt: 'x' } } });
    assert.equal(one(await run(rotten), 'u1').reason, 'no_bundle');
    assert.equal(ideasForBundle(GAME_ZIP, 'a snake game').length > 0, true);
    assert.equal(ideasForBundle('', 'x'), null);
});

test('channels: push first (Android only with a notice-aware version and notifications allowed), email fallback, none', async () => {
    const reg = { enabled: true, version: '2.4.0' };
    assert.equal(channelFor({ user: { fcm_token: 't', email: 'a@b.co' }, reg, pushMinVersion: '2.4.0' }), 'push_android');
    assert.equal(channelFor({ user: { fcm_token: 't', email: 'a@b.co' }, reg, pushMinVersion: '2.5.0' }), 'email', 'older app: email');
    assert.equal(channelFor({ user: { fcm_token: 't', email: 'a@b.co' }, reg, pushMinVersion: undefined }), 'email', 'no min version set: no Android push at all');
    assert.equal(channelFor({ user: { fcm_token: 't', email: 'a@b.co' }, reg: { enabled: false, version: '9.0.0' }, pushMinVersion: '2.4.0' }), 'email', 'notifications off in the app');
    assert.equal(channelFor({ user: { fcm_token: 't', email: 'a@b.co' }, reg: { version: '9.0.0' }, pushMinVersion: '2.4.0' }), 'email', 'permission unknown');
    assert.equal(channelFor({ user: { email: 'a@b.co' }, hasApns: true }), 'push_ios');
    assert.equal(channelFor({ user: { email: null, fcm_token: null } }), null);
    for (const bad of ['x@example.com', 'x@privaterelay.appleid.com', 'puzzleverseai+x@gmail.com', 'nope', null]) assert.equal(emailUsable(bad), false, String(bad));
    assert.equal(versionAtLeast('2.10.0', '2.9.9'), true); assert.equal(versionAtLeast('2.4', '2.4.0'), false);

    const store = makeStore({ projects: [project(1, 'p'), project(2, 'e'), project(3, 'n')], users: { p: emailUser(1, { fcm_token: 'tok' }), e: emailUser(2), n: { email: null } }, regs: { p: reg } });
    const r = await run(store, { pushMinVersion: '2.4.0' });
    assert.equal(one(r, 'p').pushKind, 'push_android'); assert.equal(one(r, 'e').pushKind, 'email'); assert.equal(one(r, 'n').reason, 'no_contact');
    assert.deepEqual(r.channels, { push_android: 1, push_ios: 0, email: 1 });
});

test('suppression list is read for email only; a suppressed address is skipped', async () => {
    const store = makeStore({ projects: [project(1, 'u1'), project(2, 'u2')], users: { u1: emailUser(1), u2: emailUser(2) } });
    const r = await run(store, { isSuppressed: (e) => e === 'person1@mail.test' });
    assert.equal(one(r, 'u1').reason, 'suppressed'); assert.equal(one(r, 'u2').decision, 'send');
});

test('usual building hours: sends within 2 h of the hour the person creates projects, never in the middle of their night', async () => {
    const at = (h) => `2026-11-20T${String(h).padStart(2, '0')}:10:00Z`;
    assert.equal(usualHourUtc([at(9), at(9), at(10)]), 9); assert.equal(usualHourUtc([]), null);
    assert.equal(insideWindow(NOW, 15, 2), true); assert.equal(insideWindow(NOW, 9, 2), false); assert.equal(insideWindow(Date.parse('2026-12-10T23:30:00Z'), 1, 2), true, 'wraps midnight'); assert.equal(insideWindow(NOW, null, 2), false);
    const store = makeStore({ projects: [project(1, 'day', { created_at: at(15) }), project(2, 'night', { created_at: at(3) })], users: { day: emailUser(1), night: emailUser(2) } });
    const r = await planRun({ store, now: NOW });
    assert.equal(one(r, 'day').decision, 'send'); assert.equal(one(r, 'night').reason, 'outside_window');
});

test('limits: per-run limit and daily cap; the newest builders go first', async () => {
    const projects = [1, 2, 3, 4].map((n) => project(n, `u${n}`, { updated_at: iso(n * D) }));
    const users = Object.fromEntries([1, 2, 3, 4].map((n) => [`u${n}`, emailUser(n)]));
    const r = await run(makeStore({ projects, users }), { policy: { ...DEFAULT_POLICY, perRunLimit: 2 } });
    assert.deepEqual(r.decisions.filter((d) => d.decision === 'send').map((d) => d.userId), ['u1', 'u2']);
    assert.deepEqual(r.decisions.filter((d) => d.reason === 'run_limit').map((d) => d.userId), ['u3', 'u4']);
    const capped = await run(makeStore({ projects, users }), { alreadyToday: 39, policy: { ...DEFAULT_POLICY, dailyCap: 40 } });
    assert.equal(capped.decisions.filter((d) => d.decision === 'send').length, 1);
    assert.equal((await run(makeStore({ projects, users }), { alreadyToday: 40 })).decisions.filter((d) => d.reason === 'daily_cap').length, 4);
});

test('the plan never writes: a read-only store is enough, and it reads the stored files only for people who are otherwise due', async () => {
    const store = makeStore({ projects: [project(1, 'u1'), project(2, 'u2')], users: { u1: emailUser(1), u2: emailUser(2, { suggestion_notifications_enabled: false }) } });
    store.readOnly = true;
    await run(store);
    assert.equal(store.inserts.length + store.updates.length, 0);
    assert.equal(store.bundleReads, 1, 'only u1 had its files read');
});

test('first week simulation: each person at most once (7-day cap), people limited by the daily cap, and nobody counted twice', async () => {
    const projects = Array.from({ length: 6 }, (_, i) => project(i + 1, `u${i + 1}`, { updated_at: iso((i + 1) * D) }));
    const users = Object.fromEntries(projects.map((p, i) => [p.creator_id, emailUser(i + 1)]));
    const store = makeStore({ projects, users, active: ['u6'] });
    const sim = await simulate({ store, now: NOW, days: 7, policy: { ...DEFAULT_POLICY, dailyCap: 2 } });
    assert.equal(sim.people, 6, 'u6 was active on day one only, so it is sent later in the week');
    assert.deepEqual(sim.perDay.map((d) => d.sends), [2, 2, 2, 0, 0, 0, 0]);
    assert.equal(sim.channels.email, 6);
    assert.equal(store.logRows.length, 0, 'the real log is untouched');
});
