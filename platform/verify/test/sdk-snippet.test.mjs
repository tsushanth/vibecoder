import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const SNIPPET = /\/\/ ---- BEGIN SNIPPET ----\n([\s\S]*?)\/\/ ---- END SNIPPET ----/.exec(read('../sdk-snippet.js'))[1];
const VIBE = read('../../sdk/vibe.js');
const WORKER_VIBE = read('../../../worker/assets/vibe.js');

const jsonRes = (status, obj, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
function load({ token = 'sess.token.value', reply } = {}) {
    const calls = []; const store = new Map(token ? [['vibe:session:myapp', token]] : []);
    const ctx = {
        location: { hostname: 'myapp.vibebuild.cc', search: '' },
        localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
        fetch: async (url, init) => { calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined }); return reply ? reply(url, init) : jsonRes(200, { verdict: 'ok', reason: 'deliverable' }); },
        AbortController, setTimeout, clearTimeout, JSON, Promise, Error, encodeURIComponent, Object, Array, Number, String, URLSearchParams, VIBE_BASE: 'https://proxy.test',
    };
    ctx.window = ctx; vm.createContext(ctx); vm.runInContext(VIBE, ctx);
    return { vibe: ctx.vibe, calls, store };
}

test('the snippet is plain ES5 and sits verbatim inside sdk/vibe.js and its byte-identical worker copy', () => {
    assert.equal(/=>|\bconst\b|\blet\b|`|\basync\b|\bawait\b|\.\.\./.test(SNIPPET), false);
    new vm.Script(SNIPPET);
    assert.ok(VIBE.includes(SNIPPET.trim()), 'sdk/vibe.js must contain the vibe.verify block from verify/sdk-snippet.js');
    assert.equal(WORKER_VIBE, VIBE);
});

test('vibe.verify exposes exactly email, find and report: there is no bulk, list or export call', () => {
    const { vibe } = load();
    assert.deepEqual(Object.keys(vibe.verify), ['email', 'find', 'report']);
    assert.deepEqual(Object.keys(vibe).sort(), ['ai', 'api', 'auth', 'db', 'device', 'notify', 'pay', 'storage', 'verify', 'version']);
});

test('email posts only the address to verify/email, works signed out, and sends the session when there is one', async () => {
    let { vibe, calls } = load({ token: null });
    assert.deepEqual(JSON.parse(JSON.stringify(await vibe.verify.email('a@example.com'))), { verdict: 'ok', reason: 'deliverable' });
    assert.equal(calls[0].url, 'https://proxy.test/myapp/verify/email'); assert.equal(calls[0].init.method, 'POST'); assert.deepEqual(calls[0].body, { address: 'a@example.com' });
    assert.equal(calls[0].init.headers.Authorization, undefined);
    ({ vibe, calls } = load());
    await vibe.verify.email('a@example.com'); assert.equal(calls[0].init.headers.Authorization, 'Bearer sess.token.value');
});

test('find needs a signed-in user (rejects locally, no request) and posts only business, country and website', async () => {
    const out = load({ token: null });
    await assert.rejects(() => out.vibe.verify.find({ business: 'Acme', country: 'NZ' }), (e) => e.status === 401 && e.code === 'unauthorized'); assert.equal(out.calls.length, 0);
    const { vibe, calls } = load({ reply: () => jsonRes(200, { address: 'info@acme.example.com', source_url: 'https://acme.example.com/', verdict: 'ok', reason: 'deliverable' }) });
    const r = await vibe.verify.find({ business: 'Acme', country: 'NZ', website: 'acme.example.com', personName: 'Jane', email: 'x@y.test' });
    assert.equal(r.address, 'info@acme.example.com');
    assert.equal(calls[0].url, 'https://proxy.test/myapp/verify/find'); assert.deepEqual(calls[0].body, { business: 'Acme', country: 'NZ', website: 'acme.example.com' });
    await vibe.verify.find({ business: 'Acme', country: 'NZ' }); assert.deepEqual(calls[1].body, { business: 'Acme', country: 'NZ' });
});

test('bad arguments reject locally with bad_request and no request', async () => {
    const { vibe, calls } = load();
    for (const f of [() => vibe.verify.email(), () => vibe.verify.email(''), () => vibe.verify.email(5), () => vibe.verify.find(), () => vibe.verify.find({ business: 'A' }), () => vibe.verify.find({ business: 'A', country: 'NZ', website: 5 }), () => vibe.verify.report({ address: 'a@example.com' }), () => vibe.verify.report()]) {
        await assert.rejects(f, (e) => e.status === 0 && e.code === 'bad_request');
    }
    assert.equal(calls.length, 0);
});

test('429 caps reject with err.status, err.code, err.retryAfter and a plain sentence as err.message; 401 clears a dead session', async () => {
    let { vibe } = load({ reply: () => jsonRes(429, { error: 'find_monthly_quota', message: 'server text' }, { 'retry-after': '3600' }) });
    await assert.rejects(() => vibe.verify.find({ business: 'A1', country: 'NZ' }), (e) => e.status === 429 && e.code === 'find_monthly_quota' && e.retryAfter === 3600 && /free address lookups/.test(e.message));
    ({ vibe } = load({ reply: () => jsonRes(429, { error: 'verify_rate_limited_ip' }) }));
    await assert.rejects(() => vibe.verify.email('a@example.com'), (e) => e.code === 'verify_rate_limited_ip' && /network/.test(e.message));
    const s = load({ reply: () => jsonRes(401, { error: 'unauthorized' }) });
    await assert.rejects(() => s.vibe.verify.email('a@example.com'), (e) => e.status === 401); assert.equal(s.store.size, 0);
    const c = load({ reply: () => jsonRes(403, { error: 'creator_not_verified' }) });
    await assert.rejects(() => c.vibe.verify.email('a@example.com'), (e) => e.status === 403 && e.code === 'creator_not_verified'); assert.equal(c.store.size, 1, 'a 403 does not sign the user out');
    const u = load({ reply: () => jsonRes(200, { verdict: 'unknown', reason: 'unavailable' }) });
    assert.deepEqual(JSON.parse(JSON.stringify(await u.vibe.verify.email('a@example.com'))), { verdict: 'unknown', reason: 'unavailable' });   // resolves, never throws
});

test('report posts address and outcome', async () => {
    const { vibe, calls } = load({ reply: () => jsonRes(200, { ok: true }) });
    assert.deepEqual(JSON.parse(JSON.stringify(await vibe.verify.report({ address: 'a@example.com', outcome: 'bounced' }))), { ok: true });
    assert.equal(calls[0].url, 'https://proxy.test/myapp/verify/report'); assert.deepEqual(calls[0].body, { address: 'a@example.com', outcome: 'bounced' });
});
