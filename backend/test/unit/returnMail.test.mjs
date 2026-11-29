import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReturnMail } from '../../services/returnMail.js';
import { TEMPLATES, templateFingerprint } from '../../lib/returnMailTemplate.js';
import { verifyClick, verifyUnsubscribe } from '../../lib/returnMailToken.js';
import { createFakeMailDb } from '../helpers/fakeMailDb.mjs';

const SECRET = 'test-secret-not-for-production-0123456789';
const U1 = '11111111-2222-3333-4444-555555555551';
const U2 = '11111111-2222-3333-4444-555555555552';
const P1 = '0a1b2c3d-1111-2222-3333-444455556661';
const NOW = Date.parse('2026-12-10T12:00:00Z');
// Approved wording for the tests only (the shipped template is a placeholder and refuses to send).
const APPROVED = { lapsed_visits: { subject: 'Hello from VibeBuild', lines: ['Your app has {visits} on its page.'], cta: 'Open your app' }, lapsed_edit: { subject: 'Hello from VibeBuild', lines: ['You can change your app.'], cta: 'Open your app' } };
const baseEnv = (o = {}) => ({ RETURN_MAIL_MODE: 'send', RETURN_MAIL_RESEND_API_KEY: 're_test_not_a_real_key', RETURN_MAIL_SECRET: SECRET, RETURN_MAIL_PUBLIC_BASE: 'https://api.test', WEB_APP_URL: 'https://web.test', RETURN_MAIL_APPROVED_FINGERPRINT: templateFingerprint(APPROVED), ...o });
const cand = (o = {}) => ({ userId: U1, email: 'alice@example.com', platform: 'android', projectId: P1, visits: 5, ...o });

function setup({ env = baseEnv(), templates = APPROVED, db = createFakeMailDb(), respond = () => new Response(JSON.stringify({ id: 'resend-1' }), { status: 200 }) } = {}) {
    const fetched = []; const emitted = []; const files = [];
    const fetchImpl = async (url, init) => { fetched.push({ url, init, body: init?.body ? JSON.parse(init.body) : null }); return respond(url, init); };
    const rm = createReturnMail({ client: db, env, fetchImpl, now: () => NOW, emit: (e, o) => emitted.push([e, o]), templates, log: { warn() {}, log() {} }, writeFile: async (p, c) => { files.push([p, c]); }, mkdir: async () => {} });
    return { rm, db, fetched, emitted, files };
}

test('off by default: nothing is read, written, fetched or rendered', async () => {
    for (const env of [{}, { RETURN_MAIL_MODE: 'off' }, { RETURN_MAIL_MODE: 'banana' }, { ...baseEnv(), RETURN_MAIL_MODE: undefined }]) {
        const s = setup({ env });
        const r = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
        assert.equal(r.mode, 'off');
        assert.deepEqual([s.db.calls.length, s.fetched.length, s.files.length, s.emitted.length], [0, 0, 0, 0]);
    }
});

test('send without an API key does nothing at all', async () => {
    const s = setup({ env: baseEnv({ RETURN_MAIL_RESEND_API_KEY: '' }) });
    const r = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
    assert.deepEqual([r.mode, r.refused], ['send', 'no_key']);
    assert.deepEqual([s.db.calls.length, s.fetched.length], [0, 0]);
});

test('send is refused until the wording is approved: placeholder text, no fingerprint, or a different fingerprint', async () => {
    for (const [name, o] of [['placeholder', { templates: TEMPLATES, env: baseEnv({ RETURN_MAIL_APPROVED_FINGERPRINT: templateFingerprint(TEMPLATES) }) }], ['no fingerprint', { env: baseEnv({ RETURN_MAIL_APPROVED_FINGERPRINT: undefined }) }], ['other fingerprint', { env: baseEnv({ RETURN_MAIL_APPROVED_FINGERPRINT: 'a'.repeat(64) }) }]]) {
        const s = setup(o);
        const r = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
        assert.equal(r.refused, name === 'placeholder' ? 'placeholder_wording' : 'wording_not_approved', name);
        assert.deepEqual([s.db.calls.length, s.fetched.length], [0, 0], name);
    }
});

test('send is refused without a signing secret, with a non-https link base, or from an address outside the verified domain', async () => {
    for (const [name, env] of [['secret', baseEnv({ RETURN_MAIL_SECRET: 'short' })], ['https', baseEnv({ RETURN_MAIL_PUBLIC_BASE: 'http://api.test' })], ['from', baseEnv({ RETURN_MAIL_FROM: 'VibeBuild <someone@gmail.com>' })], ['from lookalike', baseEnv({ RETURN_MAIL_FROM: 'x@send.vibebuild.cc.evil.test' })]]) {
        const s = setup({ env });
        const r = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
        assert.match(String(r.refused), /^(no_secret|bad_config)$/, name);
        assert.deepEqual([s.db.calls.length, s.fetched.length], [0, 0], name);
    }
});

test('a send: one request to the provider with the one-click headers, signed links, tags and an idempotency key; recorded; event written', async () => {
    const s = setup();
    const r = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
    assert.deepEqual([r.sent, r.considered], [1, 1]);
    assert.equal(s.fetched.length, 1);
    const f = s.fetched[0];
    assert.equal(f.url, 'https://api.resend.com/emails');
    assert.equal(f.init.method, 'POST');
    assert.equal(f.init.headers.Authorization, 'Bearer re_test_not_a_real_key');
    assert.equal(f.init.headers['Idempotency-Key'], `return-mail-lapsed_visits-${U1}`);
    assert.equal(f.body.from, 'VibeBuild <updates@send.vibebuild.cc>');
    assert.deepEqual(f.body.to, ['alice@example.com']);
    assert.equal(f.body.reply_to, undefined, 'no reply is asked for');
    assert.match(f.body.headers['List-Unsubscribe'], /^<https:\/\/api\.test\/api\/return-mail\/unsubscribe\?t=[A-Za-z0-9_.-]+>$/);
    assert.equal(f.body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.deepEqual(f.body.tags, [{ name: 'campaign', value: 'lapsed_visits' }, { name: 'user_id', value: U1 }]);
    // the unsubscribe link in the header and in the body verify for this user; the open link is a signed tracked click to the project
    const unsub = new URL(f.body.headers['List-Unsubscribe'].slice(1, -1)).searchParams.get('t');
    assert.deepEqual(verifyUnsubscribe(SECRET, unsub), { ok: true, userId: U1 });
    assert.ok(f.body.text.includes(unsub) && f.body.html.includes(unsub));
    const click = /https:\/\/api\.test\/api\/return-mail\/c\/([A-Za-z0-9_.-]+)/.exec(f.body.text)[1];
    assert.deepEqual(verifyClick(SECRET, click, NOW), { ok: true, userId: U1, campaign: 'lapsed_visits', dest: 'project', projectId: P1 });
    assert.ok(f.body.text.includes('5 visits'));
    // recorded and measured
    assert.deepEqual(s.db.t.return_mail_sends.map((x) => [x.user_id, x.campaign, x.status, x.provider_id]), [[U1, 'lapsed_visits', 'sent', 'resend-1']]);
    assert.deepEqual(s.emitted, [['return_mail_sent', { userId: U1, props: { campaign: 'lapsed_visits' } }]]);
});

test('who is never sent to: no email, relay address, chat-only or anonymous ids, iOS, chat platforms, bad address', async () => {
    const s = setup();
    const bad = [cand({ email: null }), cand({ email: '' }), cand({ email: 'x@privaterelay.appleid.com' }), cand({ userId: 'tg:12345' }), cand({ userId: 'anon_abc123' }), cand({ userId: 'jane@example.com' }), cand({ platform: 'ios' }), cand({ platform: 'telegram' }), cand({ platform: 'sms' }), cand({ email: 'not an email' }), cand({ email: 'a@b' }), cand({ email: 'a@example.com\r\nBcc: x@y.z' })];
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: bad });
    assert.equal(r.sent, 0);
    assert.equal(s.fetched.length, 0);
    assert.deepEqual(s.db.t.return_mail_sends, []);
    assert.ok(r.skipped.no_email >= 3 && r.skipped.not_a_real_account >= 3 && r.skipped.platform >= 3);
});

test('a suppressed person (unsubscribed, bounced, complained) is skipped; if the suppression list cannot be read, nobody is sent to', async () => {
    const db = createFakeMailDb({ return_mail_suppressions: [{ user_id: U1, reason: 'unsubscribed' }] });
    const s = setup({ db });
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand(), cand({ userId: U2, email: 'bob@example.com' })] });
    assert.deepEqual([r.sent, r.skipped.suppressed], [1, 1]);
    assert.deepEqual(s.fetched[0].body.to, ['bob@example.com']);
    const down = createFakeMailDb(); down.fail.return_mail_suppressions = { code: '57P01' };
    const d = setup({ db: down });
    const r2 = await d.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r2.sent, d.fetched.length], [0, 0]);
    assert.equal(r2.skipped.suppression_unreadable, 1);
});

test('frequency cap: one email per person per 14 days across campaigns, and one per campaign ever; an unreadable log sends nothing', async () => {
    const recent = new Date(NOW - 5 * 86400_000).toISOString();
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_visits', status: 'sent', created_at: recent }] });
    const s = setup({ db });
    let r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.skipped.frequency_cap], [0, 1], 'another campaign within 14 days');
    const old = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_visits', status: 'sent', created_at: new Date(NOW - 20 * 86400_000).toISOString() }] });
    r = await setup({ db: old }).rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
    assert.deepEqual([r.sent, r.skipped.already_sent], [0, 1], 'the same campaign is never repeated');
    r = await setup({ db: old }).rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.equal(r.sent, 1, 'a different campaign after the cap window is fine');
    const down = createFakeMailDb(); down.fail.return_mail_sends = { code: '57P01' };
    const d = setup({ db: down });
    r = await d.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, d.fetched.length], [0, 0]);
});

test('two runs racing: the loser of the claim sends nothing', async () => {
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_edit', status: 'pending', created_at: new Date(NOW).toISOString() }] });
    const real = db.from; let stale = true; // the first read of the log sees nothing (another run has not written yet), the claim then collides
    db.from = (table) => (table === 'return_mail_sends' && stale ? { select: () => ({ eq: () => { stale = false; return Promise.resolve({ data: [], error: null }); } }) } : real(table));
    const s = setup({ db });
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.skipped.already_sent, s.fetched.length], [0, 1, 0]);
});

test('the same person twice in one run, and two runs back to back, send once', async () => {
    const s = setup();
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand(), cand()] });
    assert.equal(r.sent, 1);
    const again = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.equal(again.sent, 0);
    assert.equal(s.fetched.length, 1);
});

test('the visits message is only for a published app with at least one visit; unknown counts are never reported as a number', async () => {
    const s = setup();
    const r = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand({ visits: 0 }), cand({ userId: U2, email: 'b@example.com', visits: null }), cand({ userId: '11111111-2222-3333-4444-555555555553', email: 'c@example.com', projectId: null, visits: 3 })] });
    assert.equal(r.sent, 0);
    assert.equal(s.fetched.length, 0);
    assert.equal(r.skipped.no_visits_to_report, 3);
});

test('provider failures: a server error or a dropped connection can be retried later; a refusal of the address is final; nothing throws', async () => {
    let s = setup({ respond: () => new Response('boom', { status: 503 }) });
    let r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.failed], [0, 1]);
    assert.equal(s.db.t.return_mail_sends[0].status, 'failed');
    s.rm; // a later run retries the failed one
    const ok = createReturnMail({ client: s.db, env: baseEnv(), fetchImpl: async () => new Response(JSON.stringify({ id: 'r2' }), { status: 200 }), now: () => NOW, emit() {}, templates: APPROVED, log: { warn() {}, log() {} } });
    r = await ok.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.equal(r.sent, 1);
    assert.deepEqual(s.db.t.return_mail_sends.map((x) => x.status), ['sent']);
    s = setup({ respond: () => { throw new Error('socket hang up'); } });
    r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.failed], [0, 1]);
    s = setup({ respond: () => new Response('{"message":"invalid to"}', { status: 422 }) });
    r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.failed, r.skipped.provider_refused], [0, 0, 1]);
    assert.equal(s.db.t.return_mail_sends[0].status, 'skipped');
    // and a final refusal is not retried
    r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.equal(r.sent, 0); assert.equal(s.fetched.length, 1);
});

test('a run sends at most RETURN_MAIL_MAX_PER_RUN (default 25)', async () => {
    const many = Array.from({ length: 40 }, (_, i) => cand({ userId: `11111111-2222-3333-4444-${String(100000000000 + i)}`, email: `u${i}@example.com` }));
    let s = setup();
    assert.equal((await s.rm.run({ campaign: 'lapsed_edit', candidates: many })).sent, 25);
    s = setup({ env: baseEnv({ RETURN_MAIL_MAX_PER_RUN: '3' }) });
    assert.equal((await s.rm.run({ campaign: 'lapsed_edit', candidates: many })).sent, 3);
});

test('dry run: renders the exact html and text to files, masks the address, needs no key, and writes nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rm-test-'));
    const db = createFakeMailDb(); const emitted = [];
    const env = { RETURN_MAIL_MODE: 'dry_run', RETURN_MAIL_SECRET: SECRET, RETURN_MAIL_PUBLIC_BASE: 'https://api.test', WEB_APP_URL: 'https://web.test', RETURN_MAIL_DRYRUN_DIR: dir };
    const rm = createReturnMail({ client: db, env, fetchImpl: async () => { throw new Error('a dry run never calls the network'); }, now: () => NOW, emit: (e) => emitted.push(e), log: { warn() {}, log() {} } });
    const r = await rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
    assert.deepEqual([r.mode, r.rendered, r.sent], ['dry_run', 1, 0]);
    assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
    const names = readdirSync(r.dir).sort();
    assert.deepEqual(names.map((n) => n.replace(/-[0-9a-f]{8}\./, '-X.')), ['lapsed_visits-X.html', 'lapsed_visits-X.json', 'lapsed_visits-X.txt']);
    const json = JSON.parse(readFileSync(join(r.dir, names.find((n) => n.endsWith('.json'))), 'utf8'));
    assert.equal(json.to, 'a***@example.com');
    assert.ok(readFileSync(join(r.dir, names.find((n) => n.endsWith('.txt'))), 'utf8').includes('5 visits'));
    assert.ok(readFileSync(join(r.dir, names.find((n) => n.endsWith('.html'))), 'utf8').includes('<a href="https://api.test/api/return-mail/c/'));
    assert.deepEqual(db.t.return_mail_sends, [], 'a dry run claims nothing');
    assert.deepEqual(emitted, []);
    for (const n of names) assert.ok(!readFileSync(join(r.dir, n), 'utf8').includes('alice@'), 'no full address in the files');
    // without a secret even a dry run refuses (its links could not be signed)
    assert.equal((await createReturnMail({ client: db, env: { RETURN_MAIL_MODE: 'dry_run' }, log: { warn() {}, log() {} } }).run({ campaign: 'lapsed_edit', candidates: [cand()] })).refused, 'no_secret');
});

test('provider events: a permanent bounce or a complaint suppresses the person (tag first, address as fallback); soft bounces and other events do not', async () => {
    const db = createFakeMailDb({ users: [{ user_id: U2, email: 'bob@example.com' }] });
    const s = setup({ db });
    const evt = (type, data) => ({ type, data });
    assert.deepEqual(await s.rm.handleProviderEvent(evt('email.bounced', { to: ['alice@example.com'], tags: { user_id: U1, campaign: 'lapsed_edit' }, bounce: { type: 'Permanent' } })), { handled: true, reason: 'bounced' });
    assert.deepEqual(await s.rm.handleProviderEvent(evt('email.complained', { to: ['bob@example.com'], tags: {} })), { handled: true, reason: 'complained' });
    assert.deepEqual(db.t.return_mail_suppressions.map((x) => [x.user_id, x.reason]), [[U1, 'bounced'], [U2, 'complained']]);
    assert.deepEqual(s.emitted.map((e) => [e[0], e[1].userId, e[1].props.mail_reason]), [['return_mail_suppressed', U1, 'bounced'], ['return_mail_suppressed', U2, 'complained']]);
    for (const e of [evt('email.bounced', { to: ['x@example.com'], tags: { user_id: '11111111-2222-3333-4444-555555555559' }, bounce: { type: 'Transient' } }), evt('email.delivered', { tags: { user_id: U1 } }), evt('email.opened', {}), null, 'x', {}, evt('email.bounced', { to: ['nobody@example.com'], tags: {}, bounce: { type: 'Permanent' } })]) {
        const r = await s.rm.handleProviderEvent(e);
        assert.equal(r.handled, false);
    }
    assert.equal(db.t.return_mail_suppressions.length, 2);
    // list-array tags are read too
    await s.rm.handleProviderEvent(evt('email.bounced', { to: [], tags: [{ name: 'user_id', value: '11111111-2222-3333-4444-555555555558' }], bounce: { type: 'Permanent' } }));
    assert.ok(db.t.return_mail_suppressions.some((x) => x.user_id === '11111111-2222-3333-4444-555555555558'));
});

test('unsubscribe: records the suppression once, writes the event once, and is safe to repeat', async () => {
    const s = setup();
    assert.deepEqual(await s.rm.unsubscribe(U1), { ok: true });
    assert.deepEqual(await s.rm.unsubscribe(U1), { ok: true });
    assert.deepEqual(s.db.t.return_mail_suppressions.map((x) => [x.user_id, x.reason]), [[U1, 'unsubscribed']]);
    assert.equal(s.emitted.filter((e) => e[0] === 'return_mail_unsubscribed').length, 1);
    const down = createFakeMailDb(); down.fail.return_mail_suppressions = { code: '57P01' };
    assert.deepEqual(await setup({ db: down }).rm.unsubscribe(U1), { ok: false });
    // an unsubscribed person is then never emailed
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.equal(r.sent, 0);
});

test('tracked click: a valid link records a passive event for the signed person and redirects to the app; anything else records nothing', async () => {
    const s = setup();
    await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    const token = /\/c\/([A-Za-z0-9_.-]+)/.exec(s.fetched[0].body.text)[1];
    s.emitted.length = 0;
    const r = s.rm.click(token, { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/130' });
    assert.deepEqual([r.ok, r.location], [true, `https://web.test/project/${P1}?vb_via=lapsed_edit`]);
    assert.deepEqual(s.emitted, [['tracked_link_clicked', { userId: U1, props: { campaign: 'lapsed_edit', channel: 'email' } }]]);
    // a repeat inside 10 minutes still redirects but is not counted again
    s.emitted.length = 0;
    assert.equal(s.rm.click(token, { userAgent: 'Mozilla/5.0 Chrome/130' }).ok, true);
    assert.deepEqual(s.emitted, []);
    // link scanners redirect but do not count
    const s2 = setup(); await s2.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    const t2 = /\/c\/([A-Za-z0-9_.-]+)/.exec(s2.fetched[0].body.text)[1]; s2.emitted.length = 0;
    assert.equal(s2.rm.click(t2, { userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }).ok, true);
    assert.equal(s2.rm.click(t2, { userAgent: '' }).ok, true);
    assert.deepEqual(s2.emitted, []);
    for (const bad of ['', 'junk', token.slice(0, -3) + 'aaa', undefined]) assert.equal(s.rm.click(bad, {}).ok, false);
});

test('findLapsed: ready apps made 3 to 30 days ago by people with no activity in the last 3 days; newest app, published first', async () => {
    const day = 86400_000; const iso = (d) => new Date(NOW - d * day).toISOString();
    const db = createFakeMailDb({
        users: [{ user_id: U1, email: 'alice@example.com', platform: 'android' }, { user_id: U2, email: 'bob@example.com', platform: 'android' }, { user_id: '11111111-2222-3333-4444-555555555553', email: 'c@example.com', platform: 'android' }],
        projects: [
            { id: P1, creator_id: U1, status: 'ready', created_at: iso(5), published_url: 'https://a.vibebuild.cc' },
            { id: '0a1b2c3d-1111-2222-3333-444455556662', creator_id: U1, status: 'ready', created_at: iso(4), published_url: null },
            { id: '0a1b2c3d-1111-2222-3333-444455556663', creator_id: U2, status: 'ready', created_at: iso(10), published_url: null },
            { id: '0a1b2c3d-1111-2222-3333-444455556664', creator_id: '11111111-2222-3333-4444-555555555553', status: 'ready', created_at: iso(1), published_url: null },
            { id: '0a1b2c3d-1111-2222-3333-444455556665', creator_id: '11111111-2222-3333-4444-555555555554', status: 'failed', created_at: iso(6), published_url: null },
        ],
        app_events: [{ user_id: U2, event: 'app_open', created_at: iso(1) }],
    });
    db.rpcs.vibebuild_creator_visits = ({ p_user }) => ({ data: p_user === U1 ? [{ project_id: P1, subdomain: 'a', today: 0, last_7_days: 2, last_30_days: 2, total: 2 }] : [], error: null });
    const s = setup({ db });
    const found = await s.rm.findLapsed({ campaign: 'lapsed_visits', limit: 50 });
    assert.deepEqual(found.map((c) => [c.userId, c.projectId, c.visits]), [[U1, P1, 2]]);
    const edit = await s.rm.findLapsed({ campaign: 'lapsed_edit', limit: 50 });
    assert.deepEqual(edit.map((c) => c.userId), [U1], 'U2 was active yesterday; U3 built yesterday (too recent); the failed app does not count');
    assert.equal(edit[0].projectId, P1, 'the published app is preferred over a newer unpublished one');
});

test('deleteForUser removes the person from both tables and never throws', async () => {
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_edit', status: 'sent' }, { user_id: U2, campaign: 'lapsed_edit', status: 'sent' }], return_mail_suppressions: [{ user_id: U1, reason: 'unsubscribed' }] });
    const s = setup({ db });
    assert.equal(await s.rm.deleteForUser(U1), true);
    assert.deepEqual([db.t.return_mail_sends.length, db.t.return_mail_suppressions.length], [1, 0]);
    db.fail.return_mail_sends = { code: '42P01' };
    assert.equal(await s.rm.deleteForUser(U2), true, 'a missing table (migration not applied) is not an error');
});
