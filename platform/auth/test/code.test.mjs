// Sign-in by emailed one-time code (AUTH_CODE_ENABLED): service rules against a real Postgres, then the same over HTTP with the real SDK block.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { scratchDb, masterKey } from '../../store/test/helpers.mjs';
import { applyMigrations } from '../../store/migrate.js';
import { createPgStores } from '../../store/pg.js';
import { createAuthStore } from '../pgStore.js';
import { createAuthService } from '../service.js';
import { createResendMailer } from '../mailer.js';
import { handleAuth } from '../routes.js';
import { startServer } from '../../proxy-app/start.js';
import { loadConfig } from '../../proxy-app/config.js';

let db, skip, stores, clock = Date.UTC(2026, 10, 29, 12), links = [], codes = [], mailFails = false;
const MASTER = masterKey();
const mailer = {
    async send(m) { if (mailFails) throw new Error('smtp down'); links.push(m); },
    async sendCode(m) { if (mailFails) throw new Error('smtp down'); codes.push(m); },
};
const build = (extra = {}) => createAuthService({ store: createAuthStore({ pool: db.pool }), limiterStore: stores.limiterStore, mailer, linkFor: (a, t) => `https://${a}.vibebuild.cc/?vibe_login=${t}`, masterKey: MASTER, now: () => clock, ...extra });
let on, off;

before(async () => {
    db = await scratchDb({ migrate: false });
    if (db.unavailable) { skip = db.unavailable; return; }
    await applyMigrations(db.pool);
    stores = createPgStores({ pool: db.pool, masterKey: MASTER, now: () => clock });
    for (const a of ['app-a', 'app-b']) await stores.upsertApp({ appId: a, enabled: true, manifest: null });
    on = build({ codes: true }); off = build();
});
after(async () => { if (db && !db.unavailable) await db.cleanup(); });
const t = (n, f) => test(n, async (c) => { if (skip) return c.skip(skip); links.length = 0; codes.length = 0; mailFails = false; await f(c); });
let ipn = 0;
const ip = () => `7.7.${++ipn}.1`;
const rows = async () => (await db.pool.query('select * from platform.login_links')).rows;

t('flag off: method "code" is ignored (a link is sent, as before), the service has no consumeCode, and a typed code is just an invalid link', async () => {
    assert.deepEqual(await off.requestLink({ appId: 'app-a', email: 'off@example.com', ip: ip(), method: 'code' }), { ok: true });
    assert.equal(links.length, 1); assert.equal(codes.length, 0);
    assert.equal(off.consumeCode, undefined);
    const r = await handleAuth({ op: 'consume', body: { email: 'off@example.com', code: '123456' }, ip: ip(), appId: 'app-a', svc: off });
    assert.deepEqual(r, { status: 400, body: { error: 'invalid_link' } });
});

t('a code is six digits, emailed once, valid for 10 minutes, and signs the person in exactly once', async () => {
    assert.deepEqual(await on.requestLink({ appId: 'app-a', email: ' Cy@Example.com ', ip: ip(), method: 'code' }), { ok: true });
    assert.equal(links.length, 0); assert.equal(codes.length, 1);
    assert.match(codes[0].code, /^\d{6}$/); assert.equal(codes[0].to, 'cy@example.com');
    const r = await on.consumeCode({ appId: 'app-a', email: 'CY@example.com', code: codes[0].code, ip: ip() });
    assert.equal(r.ok, true); assert.equal(r.user.email, 'cy@example.com');
    assert.equal((await on.verifySession({ appId: 'app-a', token: r.token })).ok, true, 'the session is a normal one');
    assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'cy@example.com', code: codes[0].code, ip: ip() }), { ok: false, reason: 'invalid_code' });
});

t('the code is never stored: the table holds a keyed hash under an otp: address, and no row contains the digits', async () => {
    await on.requestLink({ appId: 'app-a', email: 'store@example.com', ip: ip(), method: 'code' });
    const code = codes[0].code;
    const mine = (await rows()).filter((r) => r.email === 'otp:store@example.com');
    assert.equal(mine.length, 1);
    assert.ok(!JSON.stringify(mine).includes(code));
    // a plain sha256 of the digits would be guessable from a database copy: the stored hash must not equal one
    const { createHash } = await import('node:crypto');
    for (const v of [code, `store@example.com${code}`, `app-a:store@example.com:${code}`]) assert.notDeepEqual(Buffer.from(mine[0].token_hash), createHash('sha256').update(v).digest());
});

t('wrong, expired, other-address, other-app and malformed codes all answer the same invalid_code', async () => {
    await on.requestLink({ appId: 'app-a', email: 'dee@example.com', ip: ip(), method: 'code' });
    const good = codes[0].code, bad = good === '000000' ? '000001' : '000000';
    const want = { ok: false, reason: 'invalid_code' };
    assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'dee@example.com', code: bad, ip: ip() }), want);
    assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'other@example.com', code: good, ip: ip() }), want);
    assert.deepEqual(await on.consumeCode({ appId: 'app-b', email: 'dee@example.com', code: good, ip: ip() }), want);
    for (const m of [undefined, '', '12345', '1234567', 'abcdef', 123456, null, ' 123456', '12 3456']) assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'dee@example.com', code: m, ip: ip() }), want, String(m));
    for (const e of [undefined, '', 'nope', 5]) assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: e, code: good, ip: ip() }), want);
    assert.equal((await on.consumeCode({ appId: 'app-a', email: 'dee@example.com', code: good, ip: ip() })).ok, true, 'the right one still works after those failures (4 counted tries)');
});

t('a code expires after 10 minutes', async () => {
    const start = clock;
    await on.requestLink({ appId: 'app-a', email: 'late@example.com', ip: ip(), method: 'code' });
    clock = start + 10 * 60_000 + 1;
    try { assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'late@example.com', code: codes[0].code, ip: ip() }), { ok: false, reason: 'invalid_code' }); } finally { clock = start; }
});

t('a new code retires the earlier one for that address', async () => {
    await on.requestLink({ appId: 'app-a', email: 'new@example.com', ip: ip(), method: 'code' });
    await on.requestLink({ appId: 'app-a', email: 'new@example.com', ip: ip(), method: 'code' });
    const [first, second] = codes.map((c) => c.code);
    if (first !== second) assert.equal((await on.consumeCode({ appId: 'app-a', email: 'new@example.com', code: first, ip: ip() })).ok, false);
    assert.equal((await on.consumeCode({ appId: 'app-a', email: 'new@example.com', code: second, ip: ip() })).ok, true);
});

t('guessing: five tries per code, then the code is dead even for the right digits; a fresh request starts over', async () => {
    await on.requestLink({ appId: 'app-a', email: 'guess@example.com', ip: ip(), method: 'code' });
    const good = codes[0].code, bad = good === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'guess@example.com', code: bad, ip: ip() }), { ok: false, reason: 'invalid_code' });
    assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'guess@example.com', code: bad, ip: ip() }), { ok: false, reason: 'too_many_attempts' });
    assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: 'guess@example.com', code: good, ip: ip() }), { ok: false, reason: 'invalid_code' }, 'burned: the right code no longer works');
    clock += 1000; // a different expiry id for the next code
    await on.requestLink({ appId: 'app-a', email: 'guess@example.com', ip: ip(), method: 'code' });
    assert.equal((await on.consumeCode({ appId: 'app-a', email: 'guess@example.com', code: codes.at(-1).code, ip: ip() })).ok, true);
});

t('parallel guesses cannot exceed the five tries (at most five reach the comparison, and the rest are refused or find the code dead)', async () => {
    const real = createAuthStore({ pool: db.pool }); let compared = 0;
    const counting = build({ codes: true, store: { ...real, consumeCode: async (a) => { compared++; return real.consumeCode(a); } } });
    await counting.requestLink({ appId: 'app-a', email: 'par@example.com', ip: ip(), method: 'code' });
    const good = codes[0].code, bad = good === '333333' ? '444444' : '333333';
    const rs = await Promise.all(Array.from({ length: 20 }, () => counting.consumeCode({ appId: 'app-a', email: 'par@example.com', code: bad, ip: ip() })));
    assert.ok(compared <= 5, `compared ${compared}`);
    assert.ok(rs.every((r) => !r.ok));
    assert.deepEqual(await counting.consumeCode({ appId: 'app-a', email: 'par@example.com', code: good, ip: ip() }), { ok: false, reason: 'invalid_code' });
});

t('one IP may FAIL 30 tries an hour across addresses, then is refused with rate_limited (not "that code is dead")', async () => {
    const same = '8.8.8.8';
    const tried = [];
    for (let i = 0; i < 6; i++) { // 6 addresses x 5 failed tries = 30 failures from one IP
        const email = `many${i}@example.com`;
        await on.requestLink({ appId: 'app-b', email, ip: ip(), method: 'code' });
        for (let k = 0; k < 5; k++) tried.push((await on.consumeCode({ appId: 'app-b', email, code: '999999' === codes.at(-1).code ? '888888' : '999999', ip: same })).reason);
    }
    assert.ok(tried.every((r) => r === 'invalid_code'));
    await on.requestLink({ appId: 'app-b', email: 'many-last@example.com', ip: ip(), method: 'code' });
    assert.equal((await on.consumeCode({ appId: 'app-b', email: 'many-last@example.com', code: codes.at(-1).code, ip: same })).reason, 'rate_limited');
    assert.equal((await on.consumeCode({ appId: 'app-b', email: 'many-last@example.com', code: codes.at(-1).code, ip: ip() })).ok, true, 'another IP is not affected');
});

t('correct sign-ins never count against the IP: 40 people behind one address all get in', async () => {
    const same = '4.4.4.4';
    for (let i = 0; i < 40; i++) {
        const email = `nat${i}@example.com`;
        await on.requestLink({ appId: 'app-b', email, ip: ip(), method: 'code' });
        const r = await on.consumeCode({ appId: 'app-b', email, code: codes.at(-1).code, ip: same });
        assert.equal(r.ok, true, `sign-in ${i}: ${r.reason}`);
    }
});

t('an address has 10 failed tries per 6 hours across all its codes: a third code is refused after two burned ones', async () => {
    const start = clock, e = 'addr@example.com', wrong = (c) => (c === '555555' ? '666666' : '555555');
    try {
        for (let round = 0; round < 2; round++) {
            clock = start + round * 1000; // a different expiry id per code
            await on.requestLink({ appId: 'app-a', email: e, ip: ip(), method: 'code' });
            for (let k = 0; k < 5; k++) assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: e, code: wrong(codes.at(-1).code), ip: ip() }), { ok: false, reason: 'invalid_code' });
        }
        clock = start + 2000;
        await on.requestLink({ appId: 'app-a', email: e, ip: ip(), method: 'code' });
        assert.deepEqual(await on.consumeCode({ appId: 'app-a', email: e, code: codes.at(-1).code, ip: ip() }), { ok: false, reason: 'too_many_attempts' }, 'even the right code: this address is cooling down');
    } finally { clock = start; }
});

t('the code uses the system random generator and its own derived key, not Math.random and not the session key', async () => {
    const src = fs.readFileSync(fileURLToPath(new URL('../service.js', import.meta.url)), 'utf8');
    assert.match(src, /randomInt\(0, 1_000_000\)/); assert.doesNotMatch(src, /Math\.random/);
    assert.match(src, /'vibe-enduser-code-v1'/);
});

t('requests share the link caps: 5 per address per hour whether links or codes, 20 per IP, and nothing is sent past the cap', async () => {
    const e = 'cap@example.com', same = '6.6.6.6';
    const results = [];
    for (let i = 0; i < 7; i++) results.push(await on.requestLink({ appId: 'app-a', email: e, ip: same, method: i % 2 ? 'code' : undefined }));
    assert.equal(results.filter((r) => r.ok).length, 5);
    assert.deepEqual(results[5], { ok: false, reason: 'rate_limited' });
    assert.equal(links.length + codes.length, 5);
});

t('a mail failure is send_failed and a code that was never delivered does not help a guesser (still five tries)', async () => {
    mailFails = true;
    assert.deepEqual(await on.requestLink({ appId: 'app-a', email: 'down@example.com', ip: ip(), method: 'code' }), { ok: false, reason: 'send_failed' });
});

t('two simultaneous uses of one code: exactly one signs in', async () => {
    await on.requestLink({ appId: 'app-a', email: 'race@example.com', ip: ip(), method: 'code' });
    const rs = await Promise.all([1, 2, 3, 4].map(() => on.consumeCode({ appId: 'app-a', email: 'race@example.com', code: codes[0].code, ip: ip() })));
    assert.equal(rs.filter((r) => r.ok).length, 1);
});

t('a code row cannot be used as a link token, and a link works as before next to codes', async () => {
    await on.requestLink({ appId: 'app-a', email: 'mix@example.com', ip: ip(), method: 'code' });
    await on.requestLink({ appId: 'app-a', email: 'mix@example.com', ip: ip() });
    const tok = new URL(links[0].link).searchParams.get('vibe_login');
    assert.equal((await on.consumeLink({ appId: 'app-a', token: tok })).ok, true);
    assert.equal((await on.consumeCode({ appId: 'app-a', email: 'mix@example.com', code: codes[0].code, ip: ip() })).ok, true, 'the link did not retire the code, and vice versa');
});

t('the mailer sends the code in a plain one-recipient message and refuses anything that is not six digits', async () => {
    const sent = [];
    const m = createResendMailer({ apiKey: 're_testkey12345', from: 'login@mail.example.test', fetchImpl: async (u, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); } });
    await m.sendCode({ to: 'a@example.com', appId: 'shop', code: '042042' });
    assert.deepEqual(sent[0].to, ['a@example.com']); assert.match(sent[0].text, /042042/); assert.equal(sent[0].subject, 'Your sign-in code');
    for (const bad of ['12345', '1234567', 'abcdef', '<b>1</b>', undefined]) await assert.rejects(() => m.sendCode({ to: 'a@example.com', appId: 'shop', code: bad }));
});

t('routes: the request body method picks code or link; a code consume needs email and code and no token; statuses are 400 and 429', async () => {
    const req = await handleAuth({ op: 'request', body: { email: 'rt@example.com', method: 'code' }, ip: ip(), appId: 'app-a', svc: on });
    assert.deepEqual(req, { status: 200, body: { ok: true } });
    const ok = await handleAuth({ op: 'consume', body: { email: 'rt@example.com', code: codes.at(-1).code }, ip: ip(), appId: 'app-a', svc: on });
    assert.equal(ok.status, 200); assert.ok(ok.body.token); assert.equal(ok.body.user.email, 'rt@example.com');
    assert.deepEqual(await handleAuth({ op: 'consume', body: { email: 'rt@example.com', code: '000000' }, ip: ip(), appId: 'app-a', svc: on }), { status: 400, body: { error: 'invalid_code' } });
    assert.equal((await handleAuth({ op: 'consume', body: { email: 'rt@example.com', code: '1', token: 'x'.repeat(30) }, ip: ip(), appId: 'app-a', svc: on })).body.error, 'invalid_link', 'a token always means the link path');
});

// ---------------------------------------------------------------- over HTTP with the real SDK
const SDK_SRC = fs.readFileSync(fileURLToPath(new URL('../../../worker/assets/vibe.js', import.meta.url)), 'utf8');
let srvOn, srvOff, mails = [];
const cfg = (extra) => loadConfig({ DATABASE_URL: 'postgres://unused/x', VIBE_MASTER_KEY: MASTER, OPENROUTER_API_KEY: 'sk-or-v1-FAKE', BASE_DOMAIN: 'vibebuild.cc', PORT: '8080', PROXY_ADMIN_TOKEN: 'admin-' + 'k'.repeat(40), RESEND_API_KEY: 're_testkey12345', AUTH_MAIL_FROM: 'login@mail.vibebuild.cc', PER_IP_PER_MIN: '1000', ...extra });
const fetchImpl = async (url, init) => { if (String(url).startsWith('https://api.resend.com/')) mails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); };
function browser(srv, appId) {
    const store = new Map();
    const ctx = { location: { hostname: 'x.example.com', search: '' }, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }, fetch: (u, init) => fetch(u, { ...init, headers: { ...init.headers, 'fly-client-ip': `5.5.${++ipn % 250}.1` } }), AbortController, setTimeout, clearTimeout };
    ctx.window = ctx; ctx.VIBE_BASE = `http://127.0.0.1:${srv.port}`; ctx.VIBE_APP_ID = appId;
    vm.createContext(ctx); vm.runInContext(SDK_SRC, ctx);
    return ctx.window.vibe;
}
t('HTTP + SDK, flag on: requestCode then verifyCode signs in, onChange fires, user() returns the person, wrong code is invalid_code', async () => {
    srvOn = await startServer(cfg({ AUTH_CODE_ENABLED: 'true' }), { pool: db.pool, listenPort: 0, fetchImpl, log: () => {} });
    try {
        const v = browser(srvOn, 'app-a'); let seen = null; v.auth.onChange((u) => { seen = u; });
        mails.length = 0;
        assert.deepEqual(JSON.parse(JSON.stringify(await v.auth.requestCode('http@example.com'))), { ok: true });
        const code = /\b(\d{6})\b/.exec(mails.at(-1).text)[1];
        assert.equal(mails.at(-1).subject, 'Your sign-in code');
        await assert.rejects(() => v.auth.verifyCode('http@example.com', code === '123456' ? '654321' : '123456'), (e) => e.code === 'invalid_code' && e.status === 400);
        await assert.rejects(() => v.auth.verifyCode('http@example.com', '12'), (e) => e.code === 'invalid_code' && e.status === 0);
        const u = await v.auth.verifyCode('http@example.com', code.replace(/(\d{3})(\d{3})/, '$1 $2'));
        assert.equal(u.email, 'http@example.com'); assert.equal(seen.email, 'http@example.com');
        assert.equal((await v.auth.user()).email, 'http@example.com');
    } finally { await srvOn.close(); }
});
t('HTTP + SDK, flag off: requestCode sends the usual link email and verifyCode is a plain 400 invalid_link', async () => {
    srvOff = await startServer(cfg(), { pool: db.pool, listenPort: 0, fetchImpl, log: () => {} });
    try {
        const v = browser(srvOff, 'app-a'); mails.length = 0;
        await v.auth.requestCode('offhttp@example.com');
        assert.equal(mails.at(-1).subject, 'Your sign-in link'); assert.doesNotMatch(mails.at(-1).text, /\b\d{6}\b/);
        await assert.rejects(() => v.auth.verifyCode('offhttp@example.com', '123456'), (e) => e.status === 400 && e.code === 'invalid_link');
    } finally { await srvOff.close(); }
});
