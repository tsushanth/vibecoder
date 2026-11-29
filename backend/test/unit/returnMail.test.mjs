import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReturnMail } from '../../services/returnMail.js';
import { TEMPLATES, templateFingerprint } from '../../lib/returnMailTemplate.js';
import { verifyClick, verifyUnsubscribe } from '../../lib/returnMailToken.js';
import { createFakeMailDb } from '../helpers/fakeMailDb.mjs';

const SECRET = 'test-secret-not-for-production-0123456789';
const HASH_KEY = 'hash-key-not-for-production-0123456789abcdef';
const U1 = '11111111-2222-3333-4444-555555555551';
const U2 = '11111111-2222-3333-4444-555555555552';
const P1 = '0a1b2c3d-1111-2222-3333-444455556661';
const NOW = Date.parse('2026-12-10T12:00:00Z');
// Approved wording for the tests only (the shipped template is a placeholder and refuses to send).
const APPROVED = { lapsed_visits: { subject: 'Hello from VibeBuild', lines: ['Your app has {visits} on its page.'], cta: 'Open your app' }, lapsed_edit: { subject: 'Hello from VibeBuild', lines: ['You can change your app.'], cta: 'Open your app' } };
const baseEnv = (o = {}) => ({ RETURN_MAIL_MODE: 'send', RETURN_MAIL_RESEND_API_KEY: 're_test_not_a_real_key', RETURN_MAIL_SECRET: SECRET, RETURN_MAIL_HASH_KEY: HASH_KEY, RETURN_MAIL_HASH_KEY_ID: 'k1', RETURN_MAIL_PUBLIC_BASE: 'https://api.vibebuild.cc', WEB_APP_URL: 'https://app.vibebuild.cc', RETURN_MAIL_APPROVED_FINGERPRINT: templateFingerprint(APPROVED), ...o });
const cand = (o = {}) => ({ userId: U1, email: 'alice@example.com', platform: 'android', projectId: P1, visits: 5, ...o });

function setup({ env = baseEnv(), templates = APPROVED, db = createFakeMailDb({}, { now: () => NOW }), confirmEmail = async () => ({ ok: true }), respond = () => new Response(JSON.stringify({ id: 'resend-1' }), { status: 200 }) } = {}) {
    const fetched = []; const emitted = []; const files = [];
    const fetchImpl = async (url, init) => { fetched.push({ url, init, body: init?.body ? JSON.parse(init.body) : null }); return respond(url, init); };
    const rm = createReturnMail({ client: db, env, confirmEmail, fetchImpl, now: () => NOW, emit: (e, o) => emitted.push([e, o]), templates, log: { warn() {}, log() {} }, writeFile: async (p, c) => { files.push([p, c]); }, mkdir: async () => {} });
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
    assert.match(f.body.headers['List-Unsubscribe'], /^<https:\/\/api\.vibebuild\.cc\/api\/return-mail\/unsubscribe\?t=[A-Za-z0-9_.-]+>$/);
    assert.equal(f.body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.deepEqual(f.body.tags, [{ name: 'campaign', value: 'lapsed_visits' }, { name: 'user_id', value: U1 }]);
    // the unsubscribe link in the header and in the body verify for this user; the open link is a signed tracked click to the project
    const unsub = new URL(f.body.headers['List-Unsubscribe'].slice(1, -1)).searchParams.get('t');
    assert.deepEqual(verifyUnsubscribe(SECRET, unsub), { ok: true, userId: U1 });
    assert.ok(f.body.text.includes(unsub) && f.body.html.includes(unsub));
    const click = /https:\/\/api\.vibebuild\.cc\/api\/return-mail\/c\/([A-Za-z0-9_.-]+)/.exec(f.body.text)[1];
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
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_visits', status: 'sent', created_at: recent }] }, { now: () => NOW });
    const s = setup({ db });
    let r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.skipped.frequency_cap], [0, 1], 'another campaign within 14 days');
    const old = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_visits', status: 'sent', created_at: new Date(NOW - 20 * 86400_000).toISOString() }] }, { now: () => NOW });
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
    const ok = createReturnMail({ client: s.db, env: baseEnv(), confirmEmail: async () => ({ ok: true }), fetchImpl: async () => new Response(JSON.stringify({ id: 'r2' }), { status: 200 }), now: () => NOW, emit() {}, templates: APPROVED, log: { warn() {}, log() {} } });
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
    const env = { RETURN_MAIL_MODE: 'dry_run', RETURN_MAIL_SECRET: SECRET, RETURN_MAIL_HASH_KEY: HASH_KEY, RETURN_MAIL_PUBLIC_BASE: 'https://api.vibebuild.cc', WEB_APP_URL: 'https://app.vibebuild.cc', RETURN_MAIL_DRYRUN_DIR: dir };
    const rm = createReturnMail({ client: db, env, confirmEmail: async () => ({ ok: true }), fetchImpl: async () => { throw new Error('a dry run never calls the network'); }, now: () => NOW, emit: (e) => emitted.push(e), log: { warn() {}, log() {} } });
    const r = await rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
    assert.deepEqual([r.mode, r.rendered, r.sent], ['dry_run', 1, 0]);
    assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
    const names = readdirSync(r.dir).sort();
    assert.deepEqual(names.map((n) => n.replace(/-[0-9a-f]{8}\./, '-X.')), ['lapsed_visits-X.html', 'lapsed_visits-X.json', 'lapsed_visits-X.txt']);
    const json = JSON.parse(readFileSync(join(r.dir, names.find((n) => n.endsWith('.json'))), 'utf8'));
    assert.equal(json.to, 'a***@***', 'a company or personal domain is not shown');
    assert.equal(statSync(r.dir).mode & 0o777, 0o700);
    for (const n of names) assert.equal(statSync(join(r.dir, n)).mode & 0o777, 0o600, n);
    assert.ok(readFileSync(join(r.dir, names.find((n) => n.endsWith('.txt'))), 'utf8').includes('5 visits'));
    assert.ok(readFileSync(join(r.dir, names.find((n) => n.endsWith('.html'))), 'utf8').includes('<a href="https://api.vibebuild.cc/api/return-mail/c/DRYRUN-PLACEHOLDER-TOKEN'));
    assert.deepEqual(db.t.return_mail_sends, [], 'a dry run claims nothing');
    assert.deepEqual(emitted, []);
    for (const n of names) {
        const text = readFileSync(join(r.dir, n), 'utf8');
        assert.ok(!text.includes('alice@'), 'no full address in the files');
        assert.ok(!/[?/]([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})/.test(text), 'no live signed token in the files');
        if (!n.endsWith('.json')) assert.ok(text.includes('DRYRUN-PLACEHOLDER-TOKEN'), 'placeholder links instead');
    }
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
    assert.ok(db.t.return_mail_suppressions.every((x) => /^[0-9a-f]{64}$/.test(x.email_hash)), 'the address is kept as a hash');
    assert.equal(JSON.stringify(db.t.return_mail_suppressions).includes('example.com'), false);
    assert.deepEqual(s.emitted.map((e) => [e[0], e[1].userId, e[1].props.mail_reason]), [['return_mail_suppressed', U1, 'bounced'], ['return_mail_suppressed', U2, 'complained']]);
    for (const e of [evt('email.bounced', { to: ['x@example.com'], tags: { user_id: '11111111-2222-3333-4444-555555555559' }, bounce: { type: 'Transient' } }), evt('email.delivered', { tags: { user_id: U1 } }), evt('email.opened', {}), null, 'x', {}, evt('email.bounced', { to: ['not an address'], tags: {}, bounce: { type: 'Permanent' } })]) {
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
    assert.deepEqual([r.ok, r.location], [true, `https://app.vibebuild.cc/project/${P1}?vb_via=lapsed_edit`]);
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

// ---- review fixes -------------------------------------------------------------------------------------------------------
const twoRunners = (db, o = {}) => {
    const fetched = [];
    const mk = () => createReturnMail({ client: db, env: baseEnv(), confirmEmail: async () => ({ ok: true }), fetchImpl: async (u, i) => { fetched.push(JSON.parse(i.body)); await new Promise((r) => setTimeout(r, 5)); return new Response(JSON.stringify({ id: 'r' }), { status: 200 }); }, now: () => NOW, emit() {}, templates: APPROVED, log: { warn() {}, log() {} }, ...o });
    return { a: mk(), b: mk(), fetched };
};

test('two campaigns for the same person at the same moment send ONE email (the frequency cap is decided inside the claim)', async () => {
    const db = createFakeMailDb({}, { now: () => NOW });
    const { a, b, fetched } = twoRunners(db);
    const [r1, r2] = await Promise.all([a.run({ campaign: 'lapsed_visits', candidates: [cand()] }), b.run({ campaign: 'lapsed_edit', candidates: [cand()] })]);
    assert.equal(r1.sent + r2.sent, 1);
    assert.equal(fetched.length, 1);
    assert.equal(db.t.return_mail_sends.length, 1);
});

test('two runners taking back the same failed email send it once (only one can claim it)', async () => {
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_edit', status: 'failed', created_at: new Date(NOW - 3600_000).toISOString(), project_id: P1, visits: null }] }, { now: () => NOW });
    const { a, b, fetched } = twoRunners(db);
    const [r1, r2] = await Promise.all([a.run({ campaign: 'lapsed_edit', candidates: [cand()] }), b.run({ campaign: 'lapsed_edit', candidates: [cand()] })]);
    assert.equal(r1.sent + r2.sent, 1);
    assert.equal(fetched.length, 1);
});

test('the claim database call failing, or returning nothing usable, sends nothing', async () => {
    const down = createFakeMailDb({}, { now: () => NOW }); down.fail.claim = { code: '57P01' };
    let s = setup({ db: down });
    let r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, s.fetched.length, r.skipped.send_log_unreadable], [0, 0, 1]);
    const missing = createFakeMailDb({}, { now: () => NOW }); delete missing.rpcs.vibebuild_claim_return_mail; // migration not applied: the rpc throws
    s = setup({ db: missing });
    r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, s.fetched.length], [0, 0]);
});

test('a retry sends exactly the same message as the first attempt (same body, same idempotency key), even when time and the visit count have moved on', async () => {
    const db = createFakeMailDb({}, { now: () => NOW });
    const bodies = []; const keys = []; let first = true;
    const make = (nowMs) => createReturnMail({ client: db, env: baseEnv(), confirmEmail: async () => ({ ok: true }), now: () => nowMs, emit() {}, templates: APPROVED, log: { warn() {}, log() {} },
        fetchImpl: async (u, i) => { bodies.push(i.body); keys.push(i.headers['Idempotency-Key']); if (first) { first = false; throw new Error('socket hang up'); } return new Response(JSON.stringify({ id: 'r' }), { status: 200 }); } });
    await make(NOW).run({ campaign: 'lapsed_visits', candidates: [cand({ visits: 5 })] });
    assert.equal(db.t.return_mail_sends[0].status, 'failed');
    const r = await make(NOW + 2 * 3600_000).run({ campaign: 'lapsed_visits', candidates: [cand({ visits: 9, projectId: '0a1b2c3d-1111-2222-3333-444455556669' })] });
    assert.equal(r.sent, 1);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1], bodies[0], 'byte-identical retry');
    assert.equal(keys[1], keys[0]);
    assert.ok(JSON.parse(bodies[1]).text.includes('5 visits'));
});

test('a failed email is only retried for 20 hours; a provider "conflict" answer is left alone (never sent again, never marked final)', async () => {
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_edit', status: 'failed', created_at: new Date(NOW - 21 * 3600_000).toISOString() }] }, { now: () => NOW });
    let s = setup({ db });
    let r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, s.fetched.length], [0, 0]);
    s = setup({ respond: () => new Response('{"name":"invalid_idempotent_request"}', { status: 409 }) });
    r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, r.skipped.provider_conflict], [0, 1]);
    assert.equal(s.db.t.return_mail_sends[0].status, 'pending');
    r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.equal(s.fetched.length, 1, 'a later run does not send it again');
});

test('the address must be confirmed: unconfirmed, a different address on file, an unreadable lookup, or no auth client all mean no email', async () => {
    const authFor = (user, error = null) => ({ ...createFakeMailDb({}, { now: () => NOW }), auth: { admin: { getUserById: async () => ({ data: { user }, error }) } } });
    const run = async (client) => {
        const fetched = [];
        const rm = createReturnMail({ client: Object.assign(createFakeMailDb({}, { now: () => NOW }), client), env: baseEnv(), fetchImpl: async (u, i) => { fetched.push(i.body); return new Response('{"id":"r"}', { status: 200 }); }, now: () => NOW, emit() {}, templates: APPROVED, log: { warn() {}, log() {} } });
        const r = await rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
        return { r, fetched };
    };
    let x = await run(authFor({ id: U1, email: 'alice@example.com', email_confirmed_at: '2026-11-01T00:00:00Z' }));
    assert.deepEqual([x.r.sent, x.fetched.length], [1, 1]);
    x = await run(authFor({ id: U1, email: 'ALICE@example.com', email_confirmed_at: '2026-11-01T00:00:00Z' }));
    assert.equal(x.r.sent, 1, 'case does not matter');
    x = await run(authFor({ id: U1, email: 'alice@example.com', email_confirmed_at: null }));
    assert.deepEqual([x.r.sent, x.r.skipped.email_unconfirmed], [0, 1]);
    x = await run(authFor({ id: U1, email: 'someone.else@example.com', email_confirmed_at: '2026-11-01T00:00:00Z' }));
    assert.deepEqual([x.r.sent, x.r.skipped.email_mismatch], [0, 1]);
    x = await run(authFor(null, { message: 'down' }));
    assert.deepEqual([x.r.sent, x.r.skipped.confirm_unreadable], [0, 1]);
    x = await run({ auth: undefined });
    assert.deepEqual([x.r.sent, x.r.skipped.confirm_unreadable], [0, 1]);
    x = await run({ auth: { admin: { getUserById: async () => { throw new Error('boom'); } } } });
    assert.equal(x.r.sent, 0);
    assert.equal(x.fetched.length, 0);
});

test('suppression survives account deletion: the address hash stays, the user id goes, and the same address under a new account is still not mailed', async () => {
    const db = createFakeMailDb({ users: [{ user_id: U1, email: 'Alice@Example.com' }] }, { now: () => NOW });
    const s = setup({ db });
    assert.deepEqual(await s.rm.unsubscribe(U1), { ok: true });
    assert.equal(db.t.return_mail_suppressions.length, 1);
    assert.match(db.t.return_mail_suppressions[0].email_hash, /^[0-9a-f]{64}$/);
    assert.equal(await s.rm.deleteForUser(U1), true);
    assert.deepEqual(db.t.return_mail_suppressions.map((r) => r.user_id), [null]);
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand({ userId: U2, email: 'alice@example.com' })] });
    assert.deepEqual([r.sent, r.skipped.suppressed], [0, 1]);
    assert.equal(s.fetched.length, 0);
    const dry = setup({ db, env: baseEnv({ RETURN_MAIL_MODE: 'dry_run' }) });
    const d = await dry.rm.run({ campaign: 'lapsed_edit', candidates: [cand({ userId: U2, email: 'alice@example.com' })] });
    assert.deepEqual([d.rendered, d.skipped.suppressed, dry.files.length], [0, 1, 0], 'a dry run does not render for a suppressed address either');
    // a suppression that has no address hash has nothing left to protect and is removed with the account
    const bare = createFakeMailDb({ return_mail_suppressions: [{ user_id: U1, email_hash: null, reason: 'unsubscribed' }] }, { now: () => NOW });
    await setup({ db: bare }).rm.deleteForUser(U1);
    assert.deepEqual(bare.t.return_mail_suppressions, []);
});

test('links are built from a vibebuild.cc base: no base, the Fly app host, or a look-alike host refuses send mode', async () => {
    for (const base of [undefined, '', 'https://vibecoder-api.fly.dev', 'https://vibebuild.cc.evil.test', 'https://evilvibebuild.cc', 'http://api.vibebuild.cc']) {
        const s = setup({ env: baseEnv({ RETURN_MAIL_PUBLIC_BASE: base }) });
        const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
        assert.equal(r.refused, 'bad_config', String(base));
        assert.deepEqual([s.db.calls.length, s.fetched.length], [0, 0]);
    }
    for (const base of ['https://api.vibebuild.cc', 'https://vibebuild.cc']) assert.equal((await setup({ env: baseEnv({ RETURN_MAIL_PUBLIC_BASE: base }) }).rm.run({ campaign: 'lapsed_edit', candidates: [cand()] })).sent, 1, base);
});

test('a From with a line break or other control character is refused', async () => {
    for (const from of ['VibeBuild\r\nBcc: x@y.z <updates@send.vibebuild.cc>', 'Vibe\u0000Build <updates@send.vibebuild.cc>']) {
        const s = setup({ env: baseEnv({ RETURN_MAIL_FROM: from }) });
        assert.equal((await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] })).refused, 'bad_config');
    }
});

// ---- round 2 ------------------------------------------------------------------------------------------------------------
test('R2-1: a failed email is not taken back when another campaign already used the frequency cap', async () => {
    const db = createFakeMailDb({ return_mail_sends: [
        { user_id: U1, campaign: 'lapsed_edit', status: 'failed', created_at: new Date(NOW - 3600_000).toISOString() },
        { user_id: U1, campaign: 'lapsed_visits', status: 'sent', created_at: new Date(NOW - 1800_000).toISOString() },
    ] }, { now: () => NOW });
    const s = setup({ db });
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r.sent, s.fetched.length], [0, 0]);
    assert.equal(r.skipped.frequency_cap, 1);
    assert.equal(db.t.return_mail_sends.find((x) => x.campaign === 'lapsed_edit').status, 'failed', 'left as it was');
});

test('R2-2: a confirmed-email lookup that never answers is a "no" after the timeout, and the run finishes', async () => {
    const hung = { ...createFakeMailDb({}, { now: () => NOW }), auth: { admin: { getUserById: () => new Promise(() => {}) } } };
    const fetched = [];
    const rm = createReturnMail({ client: Object.assign(createFakeMailDb({}, { now: () => NOW }), { auth: hung.auth }), env: baseEnv({ RETURN_MAIL_CONFIRM_TIMEOUT_MS: '30' }), fetchImpl: async (u, i) => { fetched.push(i.body); return new Response('{}', { status: 200 }); }, now: () => NOW, emit() {}, templates: APPROVED, log: { warn() {}, log() {} } });
    const started = Date.now();
    const r = await rm.run({ campaign: 'lapsed_edit', candidates: [cand(), cand({ userId: U2, email: 'bob@example.com' })] });
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual([r.sent, fetched.length, r.skipped.confirm_unreadable], [0, 0, 2]);
});

test('R2-3: the suppression address hash is a keyed HMAC under a dedicated key, stored with its key id; no key means no run', async () => {
    const { createHmac, createHash } = await import('node:crypto');
    const db = createFakeMailDb({ users: [{ user_id: U1, email: 'Alice@Example.com' }] }, { now: () => NOW });
    const s = setup({ db });
    await s.rm.unsubscribe(U1);
    const row = db.t.return_mail_suppressions[0];
    assert.equal(row.hash_key_id, 'k1');
    assert.equal(row.email_hash, createHmac('sha256', HASH_KEY).update('vb-return-mail-address:v1:alice@example.com').digest('hex'));
    assert.notEqual(row.email_hash, createHash('sha256').update('alice@example.com').digest('hex'), 'not a plain, guessable hash');
    for (const env of [baseEnv({ RETURN_MAIL_HASH_KEY: undefined }), baseEnv({ RETURN_MAIL_HASH_KEY: 'short' }), baseEnv({ RETURN_MAIL_HASH_KEY_ID: 'bad id!' })]) {
        const t = setup({ env });
        const r = await t.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
        assert.deepEqual([r.refused, t.fetched.length], ['no_hash_key', 0]);
    }
    // without a key an unsubscribe still records the person, just not the address
    const bare = createFakeMailDb({ users: [{ user_id: U1, email: 'alice@example.com' }] }, { now: () => NOW });
    await setup({ db: bare, env: baseEnv({ RETURN_MAIL_HASH_KEY: undefined }) }).rm.unsubscribe(U1);
    assert.deepEqual(bare.t.return_mail_suppressions.map((r) => [r.user_id, r.email_hash]), [[U1, null]]);
});

test('R2-3: key rotation: a row under the previous key still suppresses, and rehashing moves the rows whose person still has an address', async () => {
    const { createHmac } = await import('node:crypto');
    const OLD = 'old-hash-key-not-for-production-0123456789abc';
    const oldHash = (e) => createHmac('sha256', OLD).update(`vb-return-mail-address:v1:${e}`).digest('hex');
    const db = createFakeMailDb({
        users: [{ user_id: U1, email: 'alice@example.com' }],
        return_mail_suppressions: [{ user_id: U1, email_hash: oldHash('alice@example.com'), hash_key_id: 'k0', reason: 'unsubscribed' }, { user_id: null, email_hash: oldHash('gone@example.com'), hash_key_id: 'k0', reason: 'bounced' }],
    }, { now: () => NOW });
    const rotated = baseEnv({ RETURN_MAIL_HASH_KEY_ID: 'k1', RETURN_MAIL_HASH_KEY_PREVIOUS: OLD, RETURN_MAIL_HASH_KEY_PREVIOUS_ID: 'k0' });
    const s = setup({ db, env: rotated });
    const r = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand({ userId: U2, email: 'gone@example.com' })] });
    assert.deepEqual([r.sent, r.skipped.suppressed], [0, 1], 'an address hashed under the previous key is still protected');
    assert.deepEqual(await s.rm.rehashSuppressions(), { rehashed: 1, kept_under_old_key: 1 });
    assert.deepEqual(db.t.return_mail_suppressions.map((x) => x.hash_key_id), ['k1', 'k0']);
    const after = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand({ email: 'alice@example.com' })] });
    assert.equal(after.skipped.suppressed, 1);
});

test('R2-3: a suppression made with only the person gains the address hash when a later call knows the address', async () => {
    const db = createFakeMailDb({ return_mail_suppressions: [{ user_id: U1, email_hash: null, hash_key_id: null, reason: 'unsubscribed' }] }, { now: () => NOW });
    const s = setup({ db });
    await s.rm.handleProviderEvent({ type: 'email.complained', data: { to: ['alice@example.com'], tags: { user_id: U1 } } });
    assert.equal(db.t.return_mail_suppressions.length, 1);
    assert.match(db.t.return_mail_suppressions[0].email_hash, /^[0-9a-f]{64}$/);
    assert.equal(db.t.return_mail_suppressions[0].hash_key_id, 'k1');
});

test('the click redirect target must be https on a vibebuild.cc host: anything else is refused in send mode', async () => {
    for (const url of ['http://app.vibebuild.cc', 'https://evil.example', 'https://vibebuild.cc.evil.test', 'https://user:pw@vibebuild.cc']) {
        const s = setup({ env: baseEnv({ WEB_APP_URL: url }) });
        assert.equal((await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] })).refused, 'bad_config', url);
    }
    assert.equal((await setup({ env: baseEnv({ WEB_APP_URL: undefined }) }).rm.run({ campaign: 'lapsed_edit', candidates: [cand()] })).sent, 1, 'the default host is fine');
    // and a click never redirects to a bad configured host
    const s = setup({ env: baseEnv({ WEB_APP_URL: 'http://evil.example' }) });
    await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    const tok = /\/c\/([A-Za-z0-9_.-]+)/.exec(JSON.stringify(s.fetched[0]?.body?.text || ''))?.[1];
    assert.equal(tok, undefined, 'nothing was sent with it');
    const ok = setup(); await ok.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    const t2 = /\/c\/([A-Za-z0-9_.-]+)/.exec(ok.fetched[0].body.text)[1];
    const bad = createReturnMail({ client: ok.db, env: baseEnv({ WEB_APP_URL: 'http://evil.example' }), now: () => NOW, emit() {}, log: { warn() {}, log() {} } });
    assert.equal(bad.click(t2, { userAgent: 'Mozilla/5.0' }).location.startsWith('https://vibebuild.cc/'), true);
});

test('a late answer cannot overwrite a finished row: only a pending claim is settled', async () => {
    const db = createFakeMailDb({}, { now: () => NOW });
    const s = setup({ db, respond: () => { db.t.return_mail_sends[0].status = 'sent'; db.t.return_mail_sends[0].provider_id = 'other-run'; return new Response('boom', { status: 503 }); } });
    await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([db.t.return_mail_sends[0].status, db.t.return_mail_sends[0].provider_id], ['sent', 'other-run']);
});

test('an unsettled claim older than 24 hours closes as unknown, is never resent, and still counts toward the cap', async () => {
    const db = createFakeMailDb({ return_mail_sends: [{ user_id: U1, campaign: 'lapsed_edit', status: 'pending', created_at: new Date(NOW - 25 * 3600_000).toISOString() }] }, { now: () => NOW });
    const s = setup({ db });
    const r1 = await s.rm.run({ campaign: 'lapsed_edit', candidates: [cand()] });
    assert.deepEqual([r1.sent, r1.skipped.already_sent], [0, 1]);
    const r2 = await s.rm.run({ campaign: 'lapsed_visits', candidates: [cand()] });
    assert.deepEqual([r2.sent, s.fetched.length], [0, 0]);
});
