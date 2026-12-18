import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deliverOne, linksFor, resendSender } from '../../scripts/lib/nextStepNotify/deliver.mjs';
import { planRun } from '../../scripts/lib/nextStepNotify/plan.mjs';
import { wordingHash, WORDING, buildEmail, APPROVED_WORDING_HASH, cleanAppName, langOf, noticeText } from '../../scripts/lib/nextStepNotify/wording.mjs';
import { closedGates, parseArgs, stopFile } from '../../scripts/next-step-notify.mjs';
import { verifyToken } from '../../lib/nextStepToken.js';
import { makeStore, project, emailUser, NOW, pid } from '../helpers/notifyStore.mjs';

const env = { NEXT_STEPS_TOKEN_SECRET: 'unit-test-secret-not-for-production-0123456789', NEXT_STEPS_POSTAL_ADDRESS: '1 Test Street, Testville' };
const REG = { enabled: true, version: '3.0.0' };

async function planned(users = { u1: emailUser(1) }, extra = {}) {
    const store = makeStore({ projects: Object.keys(users).map((u, i) => project(i + 1, u)), users, regs: { u1: REG }, ...extra });
    const res = await planRun({ store, now: NOW, respectWindow: false, pushMinVersion: '3.0.0' });
    return { store, decisions: res.decisions.filter((d) => d.decision === 'send') };
}
const contact = (u) => ({ email: u.email, fcmToken: u.fcm_token, apnsToken: u.apns });

test('email: the log row is written first, then the mail goes out with a one-click unsubscribe header and three signed links, then the row says sent', async () => {
    const { store, decisions } = await planned();
    const mails = [];
    const order = [];
    const realInsert = store.insertLog.bind(store); store.insertLog = async (r) => { order.push('log'); return realInsert(r); };
    const events = []; 
    const out = await deliverOne({ decision: decisions[0], contact: contact(emailUser(1)), store, events: { record: async (...a) => events.push(a) }, now: NOW, env,
        senders: { email: async (m) => { order.push('mail'); mails.push(m); return { ok: true, status: 200 }; } } });
    assert.equal(out.status, 'sent'); assert.deepEqual(order, ['log', 'mail']);
    assert.equal(store.logRows[0].status, 'sent'); assert.ok(store.logRows[0].sent_at);
    assert.deepEqual(store.inserts[0], { user_id: 'u1', project_id: pid(1), idea_ids: decisions[0].ideas.map((i) => i.id), channel: 'email', status: 'pending', dedupe_key: decisions[0].dedupeKey, ignored_streak: 0 });
    const m = mails[0];
    assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    const unsub = /<(https:\/\/[^>]+)>/.exec(m.headers['List-Unsubscribe'])[1];
    assert.match(unsub, /\/api\/suggestions\/unsubscribe\?t=/);
    assert.equal(verifyToken(new URL(unsub).searchParams.get('t'), { scope: 'all', now: NOW, env }).userId, 'u1');
    assert.match(m.text, /stop-project\?t=/); assert.match(m.text, /unsubscribe\?t=/); assert.match(m.text, /project\/00000000-0000-4000-8000-000000000001\?utm_source=nextstep&utm_medium=email&chips=1&ns=/);
    assert.ok(m.text.includes('1 Test Street, Testville') && m.html.includes('1 Test Street, Testville'));
    assert.match(m.text, /Occasional ideas for what to add to an app you made/);
    const openTok = /ns=([A-Za-z0-9_.-]+)/.exec(m.text)[1];
    assert.equal(verifyToken(openTok, { scope: 'open', now: NOW, env }).notificationId, store.logRows[0].id);
    assert.deepEqual(events[0], ['next_step_notification_sent', { userId: 'u1', props: { channel: 'email', count: decisions[0].ideas.length } }]);
});

test('dedupe: the same decision twice sends once; a failed attempt may be retried; a crash after the log write leaves a pending row that blocks a resend', async () => {
    const { store, decisions } = await planned();
    let n = 0; const senders = { email: async () => { n++; return { ok: true }; } };
    const go = () => deliverOne({ decision: decisions[0], contact: contact(emailUser(1)), store, now: NOW, env, senders });
    assert.equal((await go()).status, 'sent'); assert.equal((await go()).status, 'duplicate'); assert.equal(n, 1);

    const f = await planned();
    let ok = false; const flaky = { email: async () => ({ ok, status: 500 }) };
    const tryIt = () => deliverOne({ decision: f.decisions[0], contact: contact(emailUser(1)), store: f.store, now: NOW, env, senders: flaky });
    const first = await tryIt(); assert.equal(first.status, 'failed'); assert.equal(f.store.logRows[0].status, 'failed');
    ok = true; assert.equal((await tryIt()).status, 'sent', 'a failed row does not hold the key');

    const c = await planned();
    const boom = { email: async () => { throw new Error('process died'); } };
    assert.equal((await deliverOne({ decision: c.decisions[0], contact: contact(emailUser(1)), store: c.store, now: NOW, env, senders: boom })).status, 'failed');
    c.store.logRows.push({ id: 'x', user_id: 'u9', project_id: pid(1), status: 'pending', dedupe_key: 'ns1:k', created_at: new Date(NOW).toISOString() });
    assert.equal((await c.store.insertLog({ dedupe_key: 'ns1:k' })).duplicate, true, 'pending holds the key');
});

test('android push is data only with the project, the idea ids and signed tokens; an unregistered token is forgotten; ios gets title and body', async () => {
    const { store, decisions } = await planned({ u1: emailUser(1, { fcm_token: 'fcm-1' }) });
    assert.equal(decisions[0].pushKind, 'push_android'); assert.equal(decisions[0].channel, 'push');
    const calls = [];
    const r = await deliverOne({ decision: decisions[0], contact: { fcmToken: 'fcm-1' }, store, now: NOW, env, senders: { fcm: async (...a) => { calls.push(a); return { outcome: 'unregistered' }; } } });
    assert.equal(r.status, 'failed'); assert.deepEqual(store.cleared, [['u1', 'fcm-1']]);
    const [token, title, body, data, opts] = calls[0];
    assert.equal(token, 'fcm-1'); assert.deepEqual(opts, { dataOnly: true });
    assert.equal(data.kind, 'next_step_suggest'); assert.equal(data.projectId, pid(1)); assert.equal(data.ideas, decisions[0].ideas.map((i) => i.id).join(','));
    assert.equal(verifyToken(data.ts, { scope: 'proj', now: NOW, env }).projectId, pid(1)); assert.equal(verifyToken(data.ta, { scope: 'all', now: NOW, env }).userId, 'u1'); assert.equal(verifyToken(data.t, { scope: 'open', now: NOW, env }).userId, 'u1');
    assert.ok(title && body);
    const ios = await planned({ u1: emailUser(1) }); ios.decisions[0].pushKind = 'push_ios';
    const seen = []; const r2 = await deliverOne({ decision: ios.decisions[0], contact: { apnsToken: 'apns-1' }, store: ios.store, now: NOW, env, senders: { apns: async (...a) => { seen.push(a); } } });
    assert.equal(r2.status, 'sent'); assert.equal(seen[0][0], 'apns-1'); assert.equal(seen[0][1], WORDING.pushTitle); assert.equal(seen[0][3].projectId, pid(1));
});

test('a read-only store (the dry run) cannot write: the log insert throws', async () => {
    const { store, decisions } = await planned(); store.readOnly = true;
    await assert.rejects(() => deliverOne({ decision: decisions[0], contact: contact(emailUser(1)), store, now: NOW, env, senders: { email: async () => ({ ok: true }) } }), /read-only/);
});

test('a log write that fails sends nothing', async () => {
    const { store, decisions } = await planned(); store.insertLog = async () => ({ error: '42P01' });
    let sent = 0; const r = await deliverOne({ decision: decisions[0], contact: contact(emailUser(1)), store, now: NOW, env, senders: { email: async () => { sent++; return { ok: true }; } } });
    assert.equal(r.status, 'error'); assert.equal(sent, 0);
});

test('gates for a real send: every one is named, and all open means a send may start', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-'));
    const open = { NEXT_STEPS_NOTIFY_ENABLED: 'true', NEXT_STEPS_NOTIFY_DIR: dir, ...env };
    const base = { args: parseArgs(['--send']), env: open, schema: { userColumn: true, projectColumn: true, logTable: true }, suppressionLoaded: true, sentToday: 0, dailyCap: 40 };
    assert.deepEqual(closedGates(base), []);
    assert.match(closedGates({ ...base, args: parseArgs([]) }).join(), /--send/);
    assert.match(closedGates({ ...base, env: { ...open, NEXT_STEPS_NOTIFY_ENABLED: 'yes' } }).join(), /NOTIFY_ENABLED/);
    assert.match(closedGates({ ...base, env: { ...open, NEXT_STEPS_WORDING_OK: 'abc' } }).join(), /approved/);
    assert.deepEqual(closedGates({ ...base, env: { ...open, NEXT_STEPS_POSTAL_ADDRESS: ' ' } }), [], 'the company address is the default');
    assert.deepEqual(closedGates({ ...base, suppressionLoaded: false, emailEnabled: false }), [], 'no suppression list needed while email is off');
    assert.match(closedGates({ ...base, env: { ...open, NEXT_STEPS_NOTIFY_ENABLED: '2026-12-17T17:00:00Z' }, now: Date.parse('2026-12-17T16:59:00Z') }).join(), /starts sending at 2026-12-17T17:00:00.000Z/);
    assert.deepEqual(closedGates({ ...base, env: { ...open, NEXT_STEPS_NOTIFY_ENABLED: '2026-12-17T17:00:00Z' }, now: Date.parse('2026-12-17T17:00:00Z') }), []);
    assert.deepEqual(closedGates({ ...base, args: parseArgs(['--auto']) }), [], '--auto counts as asking to send');
    assert.match(closedGates({ ...base, env: { ...open, NEXT_STEPS_TOKEN_SECRET: 'short' } }).join(), /TOKEN_SECRET/);
    assert.match(closedGates({ ...base, suppressionLoaded: false }).join(), /suppression/);
    assert.match(closedGates({ ...base, schema: { userColumn: true, projectColumn: false, logTable: true } }).join(), /migration/);
    assert.match(closedGates({ ...base, sentToday: 40 }).join(), /daily cap/);
    for (const name of ['STOP', 'STOPPED', 'PAUSE', 'OFF']) {
        fs.writeFileSync(path.join(dir, name), '');
        assert.ok(stopFile(open)?.endsWith(name)); assert.match(closedGates(base).join(), new RegExp(name));
        fs.unlinkSync(path.join(dir, name));
    }
    assert.deepEqual(closedGates(base), []);
});

test('the wording fingerprint changes with any word, and the email states what it is without vendor names, prices or promises', () => {
    assert.match(wordingHash(), /^[0-9a-f]{16}$/);
    const mail = buildEmail({ ideas: [{ id: 'dark_mode', label: 'Add a dark mode' }], openUrl: 'https://x.test/o', stopProjectUrl: 'https://x.test/p', stopAllUrl: 'https://x.test/a', postalAddress: 'Addr' });
    assert.ok(mail.subject.length <= 60 && !/[!]/.test(mail.subject + mail.text));
    assert.doesNotMatch(mail.text + mail.html, /\b(pro|upgrade|price|earn|revenue|money|approved|app store|play store|google|apple|stripe|supabase)\b/i);
    assert.match(mail.html, /Stop all/); assert.match(mail.html, /Stop for this app/);
    assert.equal(wordingHash(), APPROVED_WORDING_HASH, 'the approved fingerprint matches the text (changing a word needs a new approval)');
});

test('resend sender: posts the message and never throws or logs the address', async () => {
    const seen = [];
    const send = resendSender({ apiKey: 'k', from: 'A <a@b.test>', fetchImpl: async (url, o) => { seen.push([url, JSON.parse(o.body)]); return { ok: true, status: 200 }; } });
    assert.deepEqual(await send({ to: 'x@y.test', subject: 's', text: 't', html: 'h', headers: { a: 'b' } }), { ok: true, status: 200 });
    assert.equal(seen[0][0], 'https://api.resend.com/emails'); assert.deepEqual(seen[0][1].to, ['x@y.test']);
    assert.deepEqual(await resendSender({ apiKey: 'k', from: 'x', fetchImpl: async () => { throw new Error('down'); } })({ to: 'x@y.test' }), { ok: false, status: 0 });
});

test('links are signed for the right person, project and notification', () => {
    const l = linksFor({ userId: 'u1', projectId: pid(1), notificationId: pid(7), now: NOW, env });
    assert.equal(verifyToken(l.tokens.proj, { scope: 'proj', now: NOW, env }).projectId, pid(1));
    assert.ok(l.openUrl.startsWith('https://vibebuild.cc/project/'));
});

// ---- the command itself: dry run by default, a real send only through every gate ----
import { main } from '../../scripts/next-step-notify.mjs';
const openEnv = (dir) => ({ NEXT_STEPS_NOTIFY_ENABLED: 'true', NEXT_STEPS_NOTIFY_DIR: dir, ...env, SUPABASE_URL: 'http://127.0.0.1:1', ['SUPABASE_SERVICE_ROLE' + '_KEY']: 'x' });
function cliStore() {
    const store = makeStore({ projects: [project(1, 'u1'), project(2, 'u2')], users: { u1: emailUser(1), u2: emailUser(2) } });
    store.schema = async () => ({ userColumn: true, projectColumn: true, logTable: true });
    return store;
}
const capture = () => { const lines = []; return { lines, out: (l) => lines.push(String(l)) }; };
const hashesFile = (dir) => { const f = path.join(dir, 'hashes.txt'); fs.writeFileSync(f, 'deadbeefdeadbeefdead'); return f; };

test('cli: no flags = dry run: prints who would get what, writes nothing, sends nothing, shows no address, id or token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-')); const store = cliStore(); const c = capture();
    let sent = 0; const senders = { email: async () => { sent++; return { ok: true }; }, fcm: async () => { sent++; return {}; }, apns: async () => { sent++; } };
    const code = await main(['--suppression-hashes', hashesFile(dir), '--any-hour', '--simulate-days', '7'], openEnv(dir), c.out, { store, senders });
    assert.equal(code, 0); assert.equal(sent, 0); assert.equal(store.logRows.length, 0); assert.equal(store.inserts.length, 0);
    const text = c.lines.join('\n');
    assert.match(text, /DRY RUN \(nothing is sent or written\)/); assert.match(text, /would be notified now: 2/); assert.match(text, /would send  person [0-9a-f]{8}/); assert.match(text, /first 7 days/);
    assert.doesNotMatch(text, /@mail\.test|u1|u2|00000000-0000|eyJ/);
});

test('cli: --send with a closed gate stops before any send and says which gate', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-')); const store = cliStore(); const c = capture();
    let sent = 0; const senders = { email: async () => { sent++; return { ok: true }; } };
    const e = { ...openEnv(dir), NEXT_STEPS_NOTIFY_ENABLED: 'false' };
    assert.equal(await main(['--send', '--suppression-hashes', hashesFile(dir)], e, c.out, { store, senders, sleep: async () => {} }), 3);
    assert.match(c.lines.join('\n'), /NOT SENDING[\s\S]*NOTIFY_ENABLED/); assert.equal(sent, 0); assert.equal(store.inserts.length, 0);
    fs.writeFileSync(path.join(dir, 'STOP'), '');
    const c2 = capture();
    assert.equal(await main(['--send', '--suppression-hashes', hashesFile(dir)], openEnv(dir), c2.out, { store, senders, sleep: async () => {} }), 3);
    assert.match(c2.lines.join('\n'), /stop file exists \(STOP\)/); assert.equal(sent, 0);
});

test('cli: --send with every gate open sends, logs, honours the per-run limit and the daily cap, and a second run sends nothing more', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-')); const store = cliStore(); const c = capture();
    const mails = []; const senders = { email: async (m) => { mails.push(m); return { ok: true }; } };
    const argv = ['--send', '--any-hour', '--limit', '1', '--suppression-hashes', hashesFile(dir)];
    assert.equal(await main(argv, openEnv(dir), c.out, { store, senders, sleep: async () => {} }), 0);
    assert.equal(mails.length, 1, 'limit 1'); assert.equal(store.logRows.filter((r) => r.status === 'sent').length, 1);
    assert.match(c.lines.join('\n'), /SEND finished: \{"sent":1/);
    const ledger = fs.readFileSync(path.join(dir, 'sends.jsonl'), 'utf8'); assert.doesNotMatch(ledger, /@|u1|u2/);
    // the second run: the first person is inside the 7-day cap, the second is sent
    await main(argv, openEnv(dir), capture().out, { store, senders, sleep: async () => {} });
    assert.equal(mails.length, 2); assert.notEqual(store.logRows[0].user_id, store.logRows[1].user_id);
    await main(argv, openEnv(dir), capture().out, { store, senders, sleep: async () => {} });
    assert.equal(mails.length, 2, 'everyone is inside their 7 days');
    // daily cap: two sent today already, cap 2 -> the gate closes and nothing is sent
    const capped = capture(); const store2 = cliStore();
    store2.logRows.push({ id: 'a', user_id: 'x1', project_id: pid(50), status: 'sent', dedupe_key: 'k1', created_at: new Date().toISOString() }, { id: 'b', user_id: 'x2', project_id: pid(51), status: 'pending', dedupe_key: 'k2', created_at: new Date().toISOString() });
    assert.equal(await main([...argv, '--daily-cap', '2'], openEnv(dir), capped.out, { store: store2, senders, sleep: async () => {} }), 3);
    assert.match(capped.lines.join('\n'), /daily cap \(2\)/); assert.equal(mails.length, 2);
});

test('cli: a stop file that appears mid-run ends the run before the next send', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-')); const store = cliStore();
    const mails = []; const senders = { email: async (m) => { mails.push(m); fs.writeFileSync(path.join(dir, 'PAUSE'), ''); return { ok: true }; } };
    await main(['--send', '--any-hour', '--suppression-hashes', hashesFile(dir)], openEnv(dir), capture().out, { store, senders, sleep: async () => {} });
    assert.equal(mails.length, 1);
});

test('cli: a suppressed address is not mailed (hash list)', async () => {
    const { createHash } = await import('node:crypto');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-')); const store = cliStore();
    const f = path.join(dir, 'h.txt'); fs.writeFileSync(f, createHash('sha256').update('person1@mail.test').digest('hex').slice(0, 20));
    const mails = []; const senders = { email: async (m) => { mails.push(m.to); return { ok: true }; } };
    await main(['--send', '--any-hour', '--suppression-hashes', f], openEnv(dir), capture().out, { store, senders, sleep: async () => {} });
    assert.deepEqual(mails, ['person2@mail.test']);
});

test('email in the person\'s app language, about their app by name; English fallback; right-to-left for Arabic', () => {
    const ideas = [{ id: 'dark_mode', label: 'Add a dark mode' }, { id: 'chart', label: 'Add a chart' }];
    const links = { openUrl: 'https://x.test/o', stopProjectUrl: 'https://x.test/p', stopAllUrl: 'https://x.test/a', postalAddress: 'Addr' };
    const en = buildEmail({ ideas, ...links, appName: 'Habit Tracker' });
    assert.equal(en.subject, 'Ideas for your app: Habit Tracker'); assert.match(en.text, /^Habit Tracker\n\n2 ideas for what to add next/);
    const es = buildEmail({ ideas, ...links, lang: 'es', appName: 'Mi lista' });
    assert.equal(es.lang, 'es'); assert.match(es.text, /2 ideas de qué añadir/); assert.match(es.subject, /: Mi lista$/); assert.doesNotMatch(es.text, /Stop all/);
    const ar = buildEmail({ ideas, ...links, lang: 'ar' }); assert.match(ar.html, /dir="rtl"/); assert.doesNotMatch(ar.subject, /:/, 'no name: the title alone');
    assert.equal(buildEmail({ ideas, ...links, lang: 'xx' }).lang, 'en');
    assert.equal(langOf('pt-BR'), 'pt'); assert.equal(langOf('in'), 'id'); assert.equal(langOf('zh-TW'), 'zh-TW'); assert.equal(langOf('zh_hant'), 'zh-TW'); assert.equal(langOf(null), 'en');
    assert.equal(cleanAppName('  My <b>app</b>\nhttps://evil.test/x  '), 'My b app /b'); assert.equal(cleanAppName(''), null);
    assert.equal([...cleanAppName('x'.repeat(80))].length, 40);
    const html = buildEmail({ ideas, ...links, appName: '"><script>' }).html; assert.doesNotMatch(html, /<script>/);
});

test('the English wording is the app\'s own English strings (one source for push, chips and email)', () => {
    const t = noticeText({ lang: 'en', n: 3 });
    assert.equal(WORDING.pushTitle, t.title); assert.equal(WORDING.pushBody(3), t.body); assert.equal(WORDING.pushBody(1), noticeText({ n: 1 }).body);
    assert.equal(WORDING.emailButton, t.open); assert.equal(WORDING.footerWhy, t.why); assert.equal(WORDING.footerStopProject, t.stopApp); assert.equal(WORDING.footerStopAll, t.stopAll);
});

test('strings.json matches the Android strings (re-run scripts/gen-next-step-strings.mjs after they change)', async (t) => {
    const gen = await import('../../scripts/gen-next-step-strings.mjs');
    if (!fs.existsSync(gen.RES_DIR)) { t.skip('no android folder here'); return; }
    assert.equal(fs.readFileSync(gen.OUT, 'utf8'), `${JSON.stringify(gen.build(), null, 1)}\n`);
    const langs = Object.keys(gen.build().langs); assert.ok(langs.length >= 74, String(langs.length));
});

test('cli --auto: before the start time it is a dry run that logs one line of counts and sends nothing; from the start time it sends', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-'));
    const mails = []; const senders = { email: async (m) => { mails.push(m); return { ok: true }; } };
    const future = { ...openEnv(dir), NEXT_STEPS_NOTIFY_ENABLED: new Date(Date.now() + 3600_000).toISOString() };
    const c = capture(); const store = cliStore();
    assert.equal(await main(['--auto', '--any-hour', '--suppression-hashes', hashesFile(dir)], future, c.out, { store, senders, sleep: async () => {} }), 0);
    assert.equal(mails.length, 0); assert.equal(store.inserts.length, 0);
    assert.equal(c.lines.length, 1); assert.match(c.lines[0], /^\[next-step-notify\] dry run \(NEXT_STEPS_NOTIFY_ENABLED starts sending at .*\): people 2, would notify 2/);
    assert.doesNotMatch(c.lines[0], /[0-9a-f]{8}  |@|u1/);
    const past = { ...openEnv(dir), NEXT_STEPS_NOTIFY_ENABLED: new Date(Date.now() - 1000).toISOString() };
    const c2 = capture();
    assert.equal(await main(['--auto', '--any-hour', '--suppression-hashes', hashesFile(dir)], past, c2.out, { store: cliStore(), senders, sleep: async () => {} }), 0);
    assert.equal(mails.length, 2); assert.match(c2.lines.join('\n'), /SEND finished: \{"sent":2/);
    const c3 = capture();
    await main(['--auto', '--any-hour'], { ...past, NEXT_STEPS_NOTIFY_ENABLED: 'dry' }, c3.out, { store: cliStore(), senders, sleep: async () => {} });
    assert.equal(mails.length, 2, '"dry" never sends');
});

test('cli --auto with email off: only push goes out, and no suppression list is needed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsn-'));
    const store = makeStore({ projects: [project(1, 'u1'), project(2, 'u2')], users: { u1: emailUser(1), u2: emailUser(2, { fcm_token: 'f2' }) }, regs: { u2: { enabled: true, version: '2.7.17' } } });
    store.schema = async () => ({ userColumn: true, projectColumn: true, logTable: true });
    const pushes = []; const c = capture();
    await main(['--auto', '--any-hour'], openEnv(dir), c.out, { store, senders: { fcm: async (...a) => { pushes.push(a); return { outcome: 'sent' }; }, email: null }, sleep: async () => {} });
    assert.equal(pushes.length, 1); assert.equal(pushes[0][0], 'f2'); assert.match(c.lines.join('\n'), /SEND finished: \{"sent":1/);
});
