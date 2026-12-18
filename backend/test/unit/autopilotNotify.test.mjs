import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planAutopilot, deliverAutopilot, buildAutopilotEmail, autopilotWordingHash, autopilotGates, emailWords, EMAIL_WORDING, appName, KIND } from '../../scripts/lib/nextStepNotify/autopilot.mjs';
import { wordingHash, APPROVED_WORDING_HASH } from '../../scripts/lib/nextStepNotify/wording.mjs';
import { visitorsWordingHash } from '../../scripts/lib/nextStepNotify/weeklyVisitors.mjs';
import { main } from '../../scripts/next-step-notify.mjs';
import { makeStore, project, emailUser, NOW, iso, H, pid } from '../helpers/notifyStore.mjs';

const OWNER = '82415a1a-097e-4290-9fbf-0e4a959b6d05';
const OTHER = '00000000-0000-4000-8000-0000000000bb';
const SECRET = { NEXT_STEPS_TOKEN_SECRET: 'x'.repeat(40), NEXT_STEPS_POSTAL_ADDRESS: '1 Main St' };
const ENV = { AUTOPILOT_ENABLED: 'allowlist', AUTOPILOT_ALLOWLIST: OWNER, ...SECRET };
const prop = (id, user, o = {}) => ({ id: `00000000-0000-4000-9000-${String(id).padStart(12, '0')}`, project_id: pid(1), user_id: user, change_text: 'Haz que la primera pantalla diga en una línea qué hace la app.', reason: 'La mayoría se va en segundos: una frase clara debería retener a más.', lang: 'es', title: 'Plantas', created_at: iso(H), ...o });
const withPending = (store, rows) => Object.assign(store, { pending: rows, notified: [], async autopilotPending() { return store.pending; }, async markAutopilotNotified(id, at) { store.notified.push([id, at]); } });

test('the other two wording fingerprints are unchanged; Autopilot has its own', () => {
    assert.equal(wordingHash(), APPROVED_WORDING_HASH);
    assert.match(autopilotWordingHash(), /^[0-9a-f]{16}$/);
    assert.notEqual(autopilotWordingHash(), visitorsWordingHash());
});

test('email lines exist for the 12 web languages, with the same keys; unknown languages fall back to English, regional ones to the base', () => {
    const keys = Object.keys(EMAIL_WORDING.en).sort();
    assert.deepEqual(Object.keys(EMAIL_WORDING).sort(), ['de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-HK', 'zh-TW'].sort());
    for (const [l, w] of Object.entries(EMAIL_WORDING)) { assert.deepEqual(Object.keys(w).sort(), keys, l); assert.match(w.intro, /\{app\}/, l); }
    assert.equal(emailWords('pt-BR'), EMAIL_WORDING.pt);
    assert.equal(emailWords('sw'), EMAIL_WORDING.en);
    assert.equal(appName('<b>My  app</b> https://x.y'), 'b My app /b');
    assert.equal(appName(''), 'Your app');
});

test('plan: before the wording is approved only allowlisted accounts get a notice; after, everyone; switch off, one a day', async () => {
    const store = withPending(makeStore({ users: { [OWNER]: emailUser(1), [OTHER]: emailUser(2) } }), [prop(1, OWNER), prop(2, OTHER)]);
    let r = await planAutopilot({ store, now: NOW, env: ENV });
    assert.deepEqual(r.decisions.map((d) => [d.userId, d.decision, d.reason || d.channel]), [[OWNER, 'send', 'email'], [OTHER, 'skip', 'not_approved']]);
    assert.equal(r.decisions[0].dedupeKey, `ap1:${prop(1, OWNER).id}`);
    assert.equal(r.decisions[0].app, 'Plantas');
    r = await planAutopilot({ store, now: NOW, env: ENV, wordingApproved: true });
    assert.equal(r.decisions.filter((d) => d.decision === 'send').length, 2);
    const off = withPending(makeStore({ users: { [OWNER]: emailUser(1, { suggestion_notifications_enabled: false }) } }), [prop(1, OWNER)]);
    assert.equal((await planAutopilot({ store: off, now: NOW, env: ENV })).decisions[0].reason, 'account_off');
    const twice = withPending(makeStore({ users: { [OWNER]: emailUser(1) }, log: [{ id: 'l', user_id: OWNER, kind: KIND, status: 'sent', created_at: iso(2 * H) }] }), [prop(1, OWNER)]);
    assert.equal((await planAutopilot({ store: twice, now: NOW, env: ENV })).decisions[0].reason, 'today');
    const noMail = withPending(makeStore({ users: { [OWNER]: emailUser(1) } }), [prop(1, OWNER)]);
    assert.equal((await planAutopilot({ store: noMail, now: NOW, env: ENV, emailEnabled: false })).decisions[0].reason, 'no_contact', 'no push and email off: nothing');
    assert.deepEqual(await planAutopilot({ store: makeStore(), now: NOW, env: ENV }), { decisions: [], users: {}, channels: { push_android: 0, email: 0 } }, 'a store without the method: nothing');
});

test('plan: an Android user with push on gets a plain push (any app version); title is the app name, body the reason in their language', async () => {
    const store = withPending(makeStore({ users: { [OWNER]: emailUser(1, { fcm_token: 'tok' }) }, regs: { [OWNER]: { enabled: true, version: '2.7.10' } } }), [prop(1, OWNER)]);
    const [d] = (await planAutopilot({ store, now: NOW, env: ENV })).decisions;
    assert.equal(d.pushKind, 'push_android');
    const pushes = [];
    const r = await deliverAutopilot({ decision: d, contact: { fcmToken: 'tok' }, store, now: NOW, env: ENV, senders: { fcm: async (...a) => { pushes.push(a); return { outcome: 'sent' }; } } });
    assert.equal(r.status, 'sent');
    assert.deepEqual(pushes[0].slice(1, 4), ['Plantas', prop(1, OWNER).reason, { kind: 'other', projectId: pid(1), autopilot: '1' }]);
    assert.equal(store.inserts[0].kind, KIND);
    assert.equal(store.notified.length, 1);
    assert.equal((await deliverAutopilot({ decision: d, contact: { fcmToken: 'tok' }, store, now: NOW, env: ENV, senders: { fcm: async () => ({ outcome: 'sent' }) } })).status, 'duplicate');
});

test('email: the proposal and reason in the creator\'s language, lines in that language, signed links, unsubscribe header', async () => {
    const store = withPending(makeStore({ users: { [OWNER]: emailUser(1) } }), [prop(1, OWNER)]);
    const [d] = (await planAutopilot({ store, now: NOW, env: ENV })).decisions;
    const mails = [];
    await deliverAutopilot({ decision: d, contact: { email: 'person1@mail.test' }, store, now: NOW, env: ENV, senders: { email: async (m) => { mails.push(m); return { ok: true }; } } });
    assert.match(mails[0].subject, /^Plantas: Haz que/);
    assert.match(mails[0].text, /Autopilot tiene una idea para Plantas/);
    assert.match(mails[0].text, /Por qué: La mayoría/);
    assert.match(mails[0].text, /utm_source=autopilot.*autopilot=1&ns=/);
    assert.match(mails[0].headers['List-Unsubscribe'], /unsubscribe\?t=/);
    const html = buildAutopilotEmail({ app: '<x>', change: 'a & b', reason: 'r', lang: 'en', openUrl: 'u', stopAllUrl: 's', postalAddress: 'p' }).html;
    assert.match(html, /&lt;x&gt;/); assert.match(html, /a &amp; b/);
});

test('gates: AUTOPILOT_ENABLED off closes it; the kind column is needed', () => {
    assert.equal(autopilotGates({ env: {}, schema: { kindColumn: true } }).length, 1);
    assert.deepEqual(autopilotGates({ env: ENV, schema: { kindColumn: true } }), []);
    assert.equal(autopilotGates({ env: ENV, schema: { kindColumn: false } }).length, 1);
});

test('job: with only the Autopilot gates open, only the Autopilot notice is sent; --autopilot-wording prints the fingerprint', async () => {
    const dir = `/tmp/ap-test-${process.pid}-${Math.random()}`;
    const hashes = `${dir}-hashes.txt`; fs.writeFileSync(hashes, 'a'.repeat(20));
    const sent = [];
    const store = withPending(Object.assign(makeStore({ projects: [project(1, OWNER)], users: { [OWNER]: emailUser(1) } }), { schema: async () => ({ userColumn: true, projectColumn: true, logTable: true, kindColumn: true }) }), [{ ...prop(1, OWNER), created_at: new Date(Date.now() - H).toISOString() }]);
    const deps = { store, senders: { email: async (m) => { sent.push(m.subject); return { ok: true }; }, fcm: async () => ({ outcome: 'sent' }), apns: async () => {} }, sleep: async () => {} };
    const code = await main(['--auto', '--any-hour', '--suppression-hashes', hashes], { ...ENV, NEXT_STEPS_NOTIFY_DIR: dir }, () => {}, deps);
    assert.equal(code, 0);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^Plantas:/);
    assert.ok(store.inserts.every((r) => r.kind === KIND));
    const fp = []; await main(['--autopilot-wording'], {}, (l) => fp.push(l), { store });
    assert.deepEqual(fp, [autopilotWordingHash()]);
    const dry = []; await main(['--any-hour'], { ...ENV, RESEND_API_KEY: 't' }, (l) => dry.push(l), { store: withPending(Object.assign(makeStore({ users: { [OWNER]: emailUser(1) } }), { schema: async () => ({ userColumn: true, projectColumn: true, logTable: true, kindColumn: true }) }), [prop(3, OWNER)]) });
    assert.ok(dry.some((l) => /autopilot notices .*would send 1/.test(l)));
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(hashes, { force: true });
});
