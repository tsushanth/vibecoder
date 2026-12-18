// vibe.db.from(t).submit / receipt: the optional vibe.db.submit block (cut out unless SUBMIT_ENABLED, worker/lib/sdkflags.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { withSdkFlags, usesSubmit, submitOn } from '../../../worker/lib/sdkflags.js';

const SRC = fs.readFileSync(fileURLToPath(new URL('../vibe.js', import.meta.url)), 'utf8');
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

function load({ src = SRC, reply, honeypot = '', form = true } = {}) {
    const calls = []; const waits = [];
    let now = 1_000_000;
    const ctx = {
        location: { hostname: 'cafe.vibebuild.cc' },
        fetch: async (url, init) => { const body = JSON.parse(init.body); calls.push({ url, body, auth: init.headers.Authorization }); return reply(body, calls.length); },
        // the SDK's own short waits (the 2 s before a send) advance a fake clock at once; the request timeout is a real timer
        setTimeout: (fn, ms) => (ms > 0 && ms <= 5000 ? (waits.push(ms), now += ms, queueMicrotask(fn), 0) : setTimeout(fn, ms)),
        clearTimeout, AbortController, JSON, Promise, Error, encodeURIComponent, Object, Array, Number, String, URLSearchParams,
        Date: { now: () => now },
        document: { readyState: 'complete', querySelector: (sel) => (sel === '[name="vb_hp"]' ? { value: honeypot } : sel === 'form[data-vibe-form]' && form ? {} : null), addEventListener() {} },
        localStorage: { getItem: () => 'sess.tok', setItem() {}, removeItem() {} },
        VIBE_BASE: 'https://proxy.test',
    };
    ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
    return { vibe: ctx.vibe, calls, waits, tick: (ms) => { now += ms; } };
}
const server = (overrides = {}) => (body, n) => {
    if (body.op === 'form') return json(200, { token: `tok${n}` });
    if (body.op === 'insert') return overrides.insert ? overrides.insert(body, n) : json(200, { id: 'row-1', created_at: 'now', receipt: 'rcpt', count: 1 });
    if (body.op === 'receipt') return json(200, { rows: [{ id: 'row-1', name: 'Ana' }] });
    return json(400, { error: 'unknown_op' });
};
const flush = () => new Promise((r) => setTimeout(r, 0));

test('a form on the page fetches its token at load; submit waits until 2 s after it, sends the honeypot and no session', async () => {
    const { vibe, calls, waits } = load({ reply: server() });
    await flush();
    assert.deepEqual(calls.map((c) => c.body), [{ op: 'form' }], 'the token is fetched when the page shows a form');
    assert.equal(calls[0].url, 'https://proxy.test/cafe/db');
    const r = await vibe.db.from('orders').submit({ name: 'Ana', contact: 'ana@example.com', items: '2' });
    assert.deepEqual(JSON.parse(JSON.stringify(r)), { id: 'row-1', created_at: 'now', receipt: 'rcpt', count: 1 });
    assert.deepEqual(calls[1].body, { op: 'insert', table: 'orders', rows: [{ name: 'Ana', contact: 'ana@example.com', items: '2' }], form: { t: 'tok1', hp: '' } });
    assert.equal(calls[1].auth, undefined, 'a send never carries a session: it is never tied to a sign-in');
    assert.deepEqual(waits, [2200]);
    await flush();
    assert.deepEqual(calls[2].body, { op: 'form' }, 'a fresh token for the next send');
});

test('the honeypot field is sent as it is (the server decides); a page without a form fetches the token on the first submit', async () => {
    const { vibe, calls } = load({ reply: server(), honeypot: 'spam', form: false });
    await flush();
    assert.equal(calls.length, 0);
    await vibe.db.from('orders').submit({ name: 'Ana', contact: '612345678' });
    assert.deepEqual(calls.slice(0, 2).map((c) => c.body.op), ['form', 'insert']);
    assert.equal(calls[1].body.form.hp, 'spam');
});

test('an expired or missing token is fetched again once; server refusals reach the app with their code', async () => {
    let first = true;
    const { vibe, calls } = load({ reply: server({ insert: (b) => (first ? ((first = false), json(400, { error: 'form_expired' })) : json(200, { id: 'r2', receipt: 'x', count: 1 })) }) });
    await flush();
    assert.equal((await vibe.db.from('orders').submit({ name: 'Ana', contact: 'ana@example.com' })).id, 'r2');
    assert.deepEqual(calls.slice(0, 4).map((c) => c.body.op), ['form', 'insert', 'form', 'insert']);
    for (const [status, code] of [[400, 'contact_invalid'], [409, 'duplicate'], [429, 'too_many_submits']]) {
        const l = load({ reply: server({ insert: () => json(status, { error: code }) }) });
        await assert.rejects(() => l.vibe.db.from('orders').submit({ name: 'Ana', contact: 'ana@example.com' }), (e) => e.code === code && e.status === status);
    }
});

test('submit checks the row and the name and contact before any request; receipt returns the one row', async () => {
    const { vibe, calls } = load({ reply: server(), form: false });
    await assert.rejects(() => vibe.db.from('orders').submit({ contact: 'a@b.co' }), (e) => e.code === 'name_invalid');
    await assert.rejects(() => vibe.db.from('orders').submit({ name: 'Ana', contact: ' ' }), (e) => e.code === 'contact_invalid');
    await assert.rejects(() => vibe.db.from('orders').submit([]), (e) => e.code === 'bad_request');
    await assert.rejects(() => vibe.db.from('Orders!').submit({ name: 'a', contact: 'b' }), (e) => e.code === 'bad_request');
    assert.equal(calls.length, 0);
    const row = await vibe.db.from('orders').receipt('rcpt');
    assert.deepEqual(JSON.parse(JSON.stringify(row)), { id: 'row-1', name: 'Ana' });
    assert.deepEqual(calls[0].body, { op: 'receipt', table: 'orders', receipt: 'rcpt' });
});

test('the block is cut out unless the flag is on or the app already calls it; select, insert, update, delete are unchanged', () => {
    const cut = withSdkFlags(SRC, {});
    assert.equal(/vibe\.db\.submit|subFetch|op: 'form'/.test(cut), false);
    assert.equal(withSdkFlags(SRC, { submit: true }).includes('BEGIN vibe.db.submit'), true);
    const { vibe } = load({ src: cut, reply: server() });
    assert.deepEqual(Object.keys(vibe.db.from('t')).sort(), ['delete', 'insert', 'select', 'update']);
    assert.equal(usesSubmit({ 'app.js': "vibe.db.from('orders').submit({ name, contact })" }), true);
    assert.equal(usesSubmit({ 'app.js': 'const o = vibe.db.from("orders"); await o.submit(row);' }), true);
    assert.equal(usesSubmit({ 'app.js': 'form.submit(); form.requestSubmit()' }), false, "a form element's own submit() is not the SDK");
    assert.equal(usesSubmit({ 'vibe.js': "x.submit({a:1})" }), false);
    assert.equal(submitOn({ SUBMIT_ENABLED: 'true' }), true);
    for (const v of [undefined, '', '1', 'TRUE']) assert.equal(submitOn({ SUBMIT_ENABLED: v }), false);
});
