import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withSdkFlags } from '../../../worker/lib/sdkflags.js';

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const VIBE = read('../../sdk/vibe.js');
const ASSET = read('../../sdk/vibe-verify.js');
const jsonRes = (status, obj, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });

function load({ token = 'sess.token.value', reply, withVerify = true } = {}) {
    const calls = []; const store = new Map(token ? [['vibe:session:myapp', token]] : []);
    const ctx = {
        location: { hostname: 'myapp.vibebuild.cc', search: '' },
        localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
        fetch: async (url, init) => { calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined }); if (reply) return reply(url, init); return jsonRes(200, { verdict: 'ok', reason: 'deliverable' }); },
        AbortController, setTimeout, clearTimeout, JSON, Promise, Error, encodeURIComponent, Object, Array, Number, String, URLSearchParams, VIBE_BASE: 'https://proxy.test',
    };
    ctx.window = ctx; vm.createContext(ctx); vm.runInContext(VIBE, ctx);
    if (withVerify) vm.runInContext(ASSET, ctx);
    return { vibe: ctx.vibe, calls, store, ctx };
}
const plain = (o) => JSON.parse(JSON.stringify(o));

test('M-4: vibe.js is byte-identical to the one on main, and so is the worker copy (the verify client is a separate asset)', (t) => {
    let main;
    // "main" is the main this checkout branched from (merge-base with origin/main), not today's tip: later changes to vibe.js on
    // main must not fail every branch that has not merged them yet (CI reruns fetch a newer origin/main).
    const git = (args) => execFileSync('git', args, { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 10_000_000 });
    try { main = git(['show', `${git(['merge-base', 'HEAD', 'origin/main']).trim()}:platform/sdk/vibe.js`]); } catch { return t.skip('origin/main is not available in this checkout'); }
    // The optional vibe.auth code block (another feature, cut out by its own flag) is not part of this comparison. It is cut out of BOTH
    // sides: before the block reached main only this checkout carries it, afterwards main carries it too.
    // The vibe.pay.confirm block (honest payments) is cut out of both sides too, for the same reason.
    const PAY_CONFIRM = /\n  \/\* BEGIN vibe\.pay\.confirm \*\/[\s\S]*?\/\* END vibe\.pay\.confirm \*\/\n/;
    // The vibe.ai.limit blocks (the clear "AI limit reached" error of the per-maker AI budget) are cut out of both sides too.
    const AI_LIMIT = /\n *\/\* BEGIN vibe\.ai\.limit \*\/[\s\S]*?\/\* END vibe\.ai\.limit \*\/(?=\n)/g;
    const cut = (s) => withSdkFlags(s, {}).replace(PAY_CONFIRM, '').replace(AI_LIMIT, '');
    const base = cut(main);
    assert.equal(cut(VIBE), base, 'platform/sdk/vibe.js must not change with this feature');
    assert.equal(cut(read('../../../worker/assets/vibe.js')), base);
    assert.equal(/verify/i.test(base), false, 'vibe.js does not even mention verify');
    // The optional block is no way into the verify client.
    const BLOCK = /\/\* BEGIN vibe\.auth\.code \*\/[\s\S]*?\/\* END vibe\.auth\.code \*\//g;
    assert.equal([...VIBE.matchAll(BLOCK)].length, 1, 'the optional block is present in this checkout');
    for (const m of VIBE.matchAll(BLOCK)) assert.equal(/vibe\.verify/.test(m[0]), false, 'the code block must not mention vibe.verify');
});

test('the asset is plain ES5, has a byte-identical worker copy, and adds exactly email, find and report to a loaded vibe.js (no bulk, list or export)', () => {
    assert.equal(/=>|\bconst\b|\blet\b|`|\basync\b|\bawait\b|\.\.\./.test(ASSET.replace(/\/\*[\s\S]*?\*\//g, '')), false);
    assert.equal(read('../../../worker/assets/vibe-verify.js'), ASSET);
    const { vibe } = load();
    assert.deepEqual(Object.keys(vibe.verify), ['email', 'find', 'report']);
    assert.equal(load({ withVerify: false }).vibe.verify, undefined, 'without the asset vibe.js has no verify');
    const loadedTwice = load(); vm.runInContext(ASSET, loadedTwice.ctx); assert.deepEqual(Object.keys(loadedTwice.vibe.verify), ['email', 'find', 'report']);
});

test('email posts only the address, never sends a session (a stale one cannot break a sign-up form), and works signed out', async () => {
    for (const token of ['sess.token.value', null]) {
        const { vibe, calls } = load({ token });
        assert.deepEqual(plain(await vibe.verify.email('a@example.com')), { verdict: 'ok', reason: 'deliverable' });
        assert.equal(calls[0].url, 'https://proxy.test/myapp/verify/email'); assert.equal(calls[0].init.method, 'POST'); assert.deepEqual(calls[0].body, { address: 'a@example.com' });
        assert.equal(calls[0].init.headers.Authorization, undefined);
    }
});

test('S-2: when the service is absent (404 flag off, 5xx, offline, timeout, owner not verified) email and find RESOLVE unknown instead of rejecting', async () => {
    const cases = [[404, { error: 'not_found' }, 'unavailable'], [503, { error: 'unavailable' }, 'unavailable'], [500, {}, 'unavailable'], [502, {}, 'unavailable'], [403, { error: 'creator_not_verified' }, 'creator_not_verified'], [403, { error: 'app_disabled' }, 'unavailable']];
    for (const [status, body, reason] of cases) {
        const { vibe } = load({ reply: () => jsonRes(status, body) });
        assert.deepEqual(plain(await vibe.verify.email('a@example.com')), { verdict: 'unknown', reason }, `email ${status}`);
        assert.deepEqual(plain(await vibe.verify.find({ business: 'Acme', country: 'NZ' })), { address: null, source_url: null, verdict: 'unknown', reason }, `find ${status}`);
    }
    const down = load({ reply: () => { throw new TypeError('offline'); } });
    assert.deepEqual(plain(await down.vibe.verify.email('a@example.com')), { verdict: 'unknown', reason: 'unavailable' });
    assert.deepEqual(plain(await down.vibe.verify.find({ business: 'Acme', country: 'NZ' })), { address: null, source_url: null, verdict: 'unknown', reason: 'unavailable' });
    assert.deepEqual(plain(await down.vibe.verify.report({ address: 'a@example.com', outcome: 'bounced' })), { ok: false });
});

test('real limits and bugs still reject: 429 with code, plain sentence and retryAfter; 400; find signed out', async () => {
    let { vibe } = load({ reply: () => jsonRes(429, { error: 'find_monthly_quota', message: 'server text' }, { 'retry-after': '3600' }) });
    await assert.rejects(() => vibe.verify.find({ business: 'A1', country: 'NZ' }), (e) => e.status === 429 && e.code === 'find_monthly_quota' && e.retryAfter === 3600 && /free address lookups/.test(e.message));
    ({ vibe } = load({ reply: () => jsonRes(429, { error: 'verify_rate_limited_ip' }) }));
    await assert.rejects(() => vibe.verify.email('a@example.com'), (e) => e.code === 'verify_rate_limited_ip' && /network/.test(e.message));
    ({ vibe } = load({ reply: () => jsonRes(400, { error: 'invalid_input', detail: 'business' }) }));
    await assert.rejects(() => vibe.verify.find({ business: 'A1', country: 'NZ' }), (e) => e.status === 400 && e.code === 'invalid_input');
    const out = load({ token: null });
    await assert.rejects(() => out.vibe.verify.find({ business: 'Acme', country: 'NZ' }), (e) => e.status === 401 && e.code === 'unauthorized'); assert.equal(out.calls.length, 0);
    await assert.rejects(() => out.vibe.verify.report({ address: 'a@example.com', outcome: 'bounced' }), (e) => e.status === 401);
});

test('find posts only business, country and website with the session; a 401 signs the stale session out', async () => {
    const { vibe, calls } = load({ reply: () => jsonRes(200, { address: 'info@acme.example.com', source_url: 'https://acme.example.com/', verdict: 'ok', reason: 'deliverable' }) });
    const r = await vibe.verify.find({ business: 'Acme', country: 'NZ', website: 'acme.example.com', personName: 'Jane', email: 'x@y.test' });
    assert.equal(r.address, 'info@acme.example.com'); assert.equal(calls[0].url, 'https://proxy.test/myapp/verify/find'); assert.equal(calls[0].init.headers.Authorization, 'Bearer sess.token.value');
    assert.deepEqual(calls[0].body, { business: 'Acme', country: 'NZ', website: 'acme.example.com' });
    const s = load({ reply: () => jsonRes(401, { error: 'unauthorized' }) });
    await assert.rejects(() => s.vibe.verify.find({ business: 'Acme', country: 'NZ' }), (e) => e.status === 401); assert.equal(s.store.size, 0);
});

test('bad arguments reject locally with bad_request and no request', async () => {
    const { vibe, calls } = load();
    for (const f of [() => vibe.verify.email(), () => vibe.verify.email(''), () => vibe.verify.email(5), () => vibe.verify.find(), () => vibe.verify.find({ business: 'A' }), () => vibe.verify.find({ business: 'A', country: 'NZ', website: 5 }), () => vibe.verify.report({ address: 'a@example.com' }), () => vibe.verify.report()]) {
        await assert.rejects(f, (e) => e.status === 0 && e.code === 'bad_request');
    }
    assert.equal(calls.length, 0);
});

test('report posts address and outcome with the session', async () => {
    const { vibe, calls } = load({ reply: () => jsonRes(200, { ok: true }) });
    assert.deepEqual(plain(await vibe.verify.report({ address: 'a@example.com', outcome: 'bounced' })), { ok: true });
    assert.equal(calls[0].url, 'https://proxy.test/myapp/verify/report'); assert.deepEqual(calls[0].body, { address: 'a@example.com', outcome: 'bounced' }); assert.equal(calls[0].init.headers.Authorization, 'Bearer sess.token.value');
});
