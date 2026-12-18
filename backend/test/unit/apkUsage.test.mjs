import '../helpers/env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { zip, file } from '../helpers/zip.mjs';
import { readZip } from '../../lib/zipKit.js';
import { withApkPing, injectPing, pingScript, downloadToken, readDownloadToken, MARKER, INSTALL_KEY, INSTALL_DAY_KEY } from '../../lib/apkUsage.js';
import { createApkUsageRouter, parseOpen, OPENS_PER_ADDRESS_PER_DAY } from '../../routes/apkUsage.routes.js';
import { listen } from '../helpers/http.mjs';

const P = '11111111-1111-4111-8111-111111111111';
const IID = 'c'.repeat(32);
const SECRET = process.env.INTERNAL_SECRET;
const PING = 'https://vibecoder-api.fly.dev/api/apk/open';

// The build worker's own reader (worker/server.js unzipBundle): central directory -> local header -> data, inflate when method 8.
function workerUnzip(b64) {
    const z = Buffer.from(b64, 'base64'); const out = {};
    let eocd = -1; for (let i = z.length - 22; i >= 0; i--) if (z.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    let off = z.readUInt32LE(eocd + 16);
    for (let n = 0, total = z.readUInt16LE(eocd + 10); n < total; n++) {
        const method = z.readUInt16LE(off + 10), csize = z.readUInt32LE(off + 20), nl = z.readUInt16LE(off + 28), el = z.readUInt16LE(off + 30), cl = z.readUInt16LE(off + 32), lho = z.readUInt32LE(off + 42);
        const name = z.subarray(off + 46, off + 46 + nl).toString('utf8');
        const data = lho + 30 + z.readUInt16LE(lho + 26) + z.readUInt16LE(lho + 28);
        const body = z.subarray(data, data + csize);
        out[name] = (method === 8 ? zlib.inflateRawSync(body) : body).toString('utf8');
        off += 46 + nl + el + cl;
    }
    return out;
}

const BUNDLE = zip([
    file('index.html', '<!doctype html><html><body><h1>Hi</h1><script src="app.js"></script></body></html>'),
    file('app.js', 'console.log("x")', { deflate: false }),
    file('css/style.css', 'body{color:red}'),
]);

test('the ping goes into the root index.html only; every other file is unchanged; the worker and a strict reader both read it', () => {
    const out = withApkPing(BUNDLE, P, { pingUrl: PING });
    assert.notEqual(out, BUNDLE);
    const files = workerUnzip(out);
    assert.deepEqual(Object.keys(files).sort(), ['app.js', 'css/style.css', 'index.html']);
    assert.equal(files['app.js'], 'console.log("x")');
    assert.equal(files['css/style.css'], 'body{color:red}');
    assert.match(files['index.html'], new RegExp(`<script ${MARKER}>.*</script></body></html>$`));
    assert.ok(files['index.html'].includes(`p=${P}&i=`));
    // sizes and CRC-32 must match what the directory says (readZip checks both)
    const strict = readZip(Buffer.from(out, 'base64'));
    assert.equal(strict.files.length, 3);
    const tmp = mkdtempSync(join(tmpdir(), 'vb-apkzip-'));
    try {
        writeFileSync(join(tmp, 'b.zip'), Buffer.from(out, 'base64'));
        const t = spawnSync('unzip', ['-t', join(tmp, 'b.zip')], { encoding: 'utf8' });
        if (!t.error) assert.equal(t.status, 0, t.stdout + t.stderr);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('added once: a bundle that already carries it is returned as is', () => {
    const once = withApkPing(BUNDLE, P, { pingUrl: PING });
    assert.equal(withApkPing(once, P, { pingUrl: PING }), once);
    assert.equal(injectPing('<p>no body tag</p>', P, PING).endsWith('</script>'), true);
});

test('never blocks an export: no root index.html, a broken zip, a bad project id or an encrypted entry give the bundle back unchanged', () => {
    const nested = zip([file('site/index.html', '<body></body>')]);
    assert.equal(withApkPing(nested, P), nested);
    assert.equal(withApkPing('bm90IGEgemlw', P), 'bm90IGEgemlw');
    assert.equal(withApkPing(BUNDLE, 'not-a-uuid'), BUNDLE);
    assert.equal(withApkPing(null, P), null);
    const z = Buffer.from(BUNDLE, 'base64');
    const cd = z.readUInt32LE(z.length - 22 + 16);
    z.writeUInt16LE(1, cd + 8); // first entry flagged as encrypted
    const enc = z.toString('base64');
    assert.equal(withApkPing(enc, P), enc);
});

test('pingScript only takes a uuid and a plain https address', () => {
    assert.throws(() => pingScript('x'), /project id/);
    assert.throws(() => pingScript(P, 'http://example.com/x'), /https/);
    assert.throws(() => pingScript(P, 'https://u:p@example.com/x'), /https/);
});

// Runs the script as the exported app would, with a fake WebView: localStorage, crypto, fetch and the clock.
function runScript(html, { store = new Map(), online = true, fetchFails = false, day = '2026-12-16T10:00:00Z' } = {}) {
    const src = /<script [^>]*>([\s\S]*)<\/script>/.exec(html)[1];
    const sent = []; const timers = [];
    const RealDate = Date;
    const ctx = {
        window: {}, navigator: { onLine: online },
        crypto: { getRandomValues: (b) => { for (let i = 0; i < b.length; i++) b[i] = i * 7 + 1; return b; } },
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return 1; },
        fetch: (url, init) => { sent.push({ url, init }); return fetchFails ? Promise.reject(new Error('offline')) : Promise.resolve({}); },
        Date: class extends RealDate { constructor(...a) { super(...(a.length ? a : [day])); } },
        Uint8Array,
    };
    ctx.window.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
    vm.runInNewContext(src, ctx);
    return { sent, timers, store };
}

test('in the app: first open makes an install id and posts once after a delay; the same day again sends nothing; next day sends again', async () => {
    const html = injectPing('<body></body>', P, PING);
    const a = runScript(html);
    assert.equal(a.sent.length, 0, 'nothing is sent while the app starts');
    assert.equal(a.timers[0].ms, 3000);
    a.timers[0].fn();
    await new Promise((r) => setImmediate(r));
    const id = a.store.get(INSTALL_KEY);
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(a.sent[0].url, PING);
    assert.equal(a.sent[0].init.mode, 'no-cors');
    assert.equal(a.sent[0].init.body, `p=${P}&i=${id}`);
    assert.equal(a.store.get(INSTALL_DAY_KEY), '2026-12-16');

    const b = runScript(html, { store: a.store });
    assert.equal(b.timers.length, 0, 'second open the same UTC day: no ping');
    const c = runScript(html, { store: a.store, day: '2026-12-17T01:00:00Z' });
    c.timers[0].fn();
    assert.equal(c.sent[0].init.body, `p=${P}&i=${id}`, 'same install id the next day');
});

test('in the app: offline or a failed post marks nothing, so the next open tries again; a broken storage never throws', async () => {
    const html = injectPing('<body></body>', P, PING);
    const off = runScript(html, { online: false });
    off.timers[0].fn();
    assert.equal(off.sent.length, 0);
    assert.equal(off.store.has(INSTALL_DAY_KEY), false);
    const failed = runScript(html, { fetchFails: true });
    failed.timers[0].fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(failed.store.has(INSTALL_DAY_KEY), false);
    const src = /<script [^>]*>([\s\S]*)<\/script>/.exec(html)[1];
    assert.doesNotThrow(() => vm.runInNewContext(src, { window: { get localStorage() { throw new Error('blocked'); } }, navigator: {}, setTimeout, Date, Uint8Array }));
});

test('download tokens: genuine and unexpired only, and only an export path and a plain file name', () => {
    const now = Date.UTC(2026, 11, 16, 12);
    const t = downloadToken(SECRET, { projectId: P, path: `_apk-exports/${'a'.repeat(36)}.apk`, fileName: 'My_App.apk', expiresAtSec: now / 1000 + 600 });
    assert.deepEqual(readDownloadToken(SECRET, t, now), { projectId: P, path: `_apk-exports/${'a'.repeat(36)}.apk`, fileName: 'My_App.apk', expiresAtSec: now / 1000 + 600 });
    assert.equal(readDownloadToken(SECRET, t, now + 601_000), null, 'expired');
    assert.equal(readDownloadToken('another-secret-0123456789', t, now), null, 'other key');
    assert.equal(readDownloadToken(SECRET, t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A'), now), null, 'tampered');
    const site = downloadToken(SECRET, { projectId: P, path: 'myapp/index.html', fileName: 'x.apk', expiresAtSec: now / 1000 + 600 });
    assert.equal(readDownloadToken(SECRET, site, now), null, 'a site file is never handed out');
});

test('parseOpen takes a uuid and a 32-hex id only', () => {
    assert.deepEqual(parseOpen(`p=${P.toUpperCase()}&i=${IID}`), { projectId: P, installId: IID });
    for (const b of [`p=${P}&i=short`, `p=x&i=${IID}`, '', null, 'p='.padEnd(300, 'a')]) assert.equal(parseOpen(b), null);
});

async function serveRouter(opts = {}) {
    const calls = []; const reports = []; const signed = [];
    const app = express();
    app.set('trust proxy', 1);
    app.use('/api/apk', createApkUsageRouter({
        client: { rpc: async (name, args) => { calls.push([name, args]); return opts.rpcError ? { error: { code: '42883' } } : { data: true }; } },
        storage: () => ({ from: (bucket) => ({ createSignedUrl: async (path, sec, o) => { signed.push({ bucket, path, sec, o }); return { data: { signedUrl: `https://storage.test/${path}?sig=1` } }; } }) }),
        secret: () => SECRET, report: (f) => reports.push(f), now: opts.now,
    }));
    const s = await listen(app);
    const settle = () => new Promise((r) => setTimeout(r, 20));
    return { calls, reports, signed, base: s.base, close: s.close, settle };
}
const WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; SM-S901B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36';
const open = (base, body, ua = WEBVIEW, ip = '9.9.9.9') => fetch(`${base}/api/apk/open`, { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': ua, 'x-forwarded-for': ip }, body });

test('POST /api/apk/open: always 204; records a valid ping; ignores junk and bots; caps one address per app per day', async () => {
    const s = await serveRouter();
    const r = await open(s.base, `p=${P}&i=${IID}`);
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), null, 'no CORS answer: the app never reads it');
    assert.equal((await open(s.base, 'garbage')).status, 204);
    assert.equal((await open(s.base, `p=${P}&i=${IID}`, 'curl/8.4')).status, 204);
    await s.settle();
    assert.deepEqual(s.calls, [['vibebuild_record_apk_open', { p_project: P, p_iid: IID }]]);
    for (let i = 0; i < OPENS_PER_ADDRESS_PER_DAY + 5; i++) await open(s.base, `p=${P}&i=${IID}`, WEBVIEW, '1.2.3.4');
    await s.settle();
    assert.equal(s.calls.length, 1 + OPENS_PER_ADDRESS_PER_DAY);
    await s.close();
});

test('POST /api/apk/open: a database failure is reported, the app still gets 204', async () => {
    const s = await serveRouter({ rpcError: true });
    assert.equal((await open(s.base, `p=${P}&i=${IID}`)).status, 204);
    await s.settle();
    assert.deepEqual(s.reports, ['apk:open']);
    await s.close();
});

test('GET /api/apk/download/:token: redirects to a fresh short storage link and counts once per link; bad or expired links 410', async () => {
    const s = await serveRouter();
    const path = `_apk-exports/${'b'.repeat(36)}.apk`;
    const t = downloadToken(SECRET, { projectId: P, path, fileName: 'Date_App.apk', expiresAtSec: Math.floor(Date.now() / 1000) + 600 });
    const r = await fetch(`${s.base}/api/apk/download/${t}`, { redirect: 'manual' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), `https://storage.test/${path}?sig=1`);
    assert.deepEqual(s.signed[0], { bucket: 'deployments', path, sec: 60, o: { download: 'Date_App.apk' } });
    await fetch(`${s.base}/api/apk/download/${t}`, { redirect: 'manual' });
    await s.settle();
    assert.deepEqual(s.calls, [['vibebuild_record_apk_download', { p_project: P }]]);
    assert.equal((await fetch(`${s.base}/api/apk/download/nonsense`, { redirect: 'manual' })).status, 410);
    const old = downloadToken(SECRET, { projectId: P, path, fileName: 'a.apk', expiresAtSec: 1000 });
    assert.equal((await fetch(`${s.base}/api/apk/download/${old}`, { redirect: 'manual' })).status, 410);
    await s.close();
});
