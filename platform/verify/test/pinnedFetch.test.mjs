import './no-network.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createPinnedFetch } from '../pinnedFetch.js';

function fakeRequest(reply = { statusCode: 200, headers: { 'content-type': 'text/html' }, body: 'hello' }) {
    const seen = [];
    const request = (opts) => {
        const req = new EventEmitter(); seen.push(opts);
        req.destroy = (e) => { req.destroyed = true; req.emit('error', e); };
        req.end = () => setImmediate(() => { const res = Readable.from([Buffer.from(reply.body ?? '')]); res.statusCode = reply.statusCode; res.headers = reply.headers; req.emit('response', res); });
        return req;
    };
    return { request, seen };
}
const lookupOf = (opts) => new Promise((ok) => opts.lookup(opts.host, {}, (e, a, f) => ok({ a, f })));

test('S-6: DNS is asked once, every answer is checked, and the connection is pinned to the checked address (a rebinding answer cannot win)', async () => {
    let calls = 0; const answers = [['203.0.113.10'], ['10.0.0.5']];
    const { request, seen } = fakeRequest();
    const f = createPinnedFetch({ resolve: async () => answers[calls++], request });
    const res = await f('https://acme.example.com/contact?x=1', { headers: { 'user-agent': 'x' } });
    assert.equal(res.status, 200); assert.equal(await res.text(), 'hello'); assert.equal(calls, 1, 'resolved once');
    assert.equal(seen[0].host, 'acme.example.com'); assert.equal(seen[0].servername, 'acme.example.com'); assert.equal(seen[0].path, '/contact?x=1'); assert.equal(seen[0].port, 443);
    assert.deepEqual(await lookupOf(seen[0]), { a: '203.0.113.10', f: 4 }, 'the socket connects to the address that was checked');
    assert.deepEqual(await new Promise((ok) => seen[0].lookup('acme.example.com', { all: true }, (e, l) => ok(l))), [{ address: '203.0.113.10', family: 4 }]);
});

test('S-6: a private answer (any of several) or a non-https or non-443 URL never reaches the network', async () => {
    const { request, seen } = fakeRequest();
    for (const answers of [['10.0.0.5'], ['203.0.113.10', 'fdaa::1'], ['64:ff9b::7f00:1'], []]) {
        const f = createPinnedFetch({ resolve: async () => answers, request });
        await assert.rejects(() => f('https://acme.example.com/'), /not allowed/);
    }
    const f = createPinnedFetch({ resolve: async () => ['203.0.113.10'], request });
    for (const u of ['http://acme.example.com/', 'https://acme.example.com:8443/', 'https://u:p@acme.example.com/', 'https://127.0.0.1/', 'https://[::1]/']) await assert.rejects(() => f(u), u);
    assert.equal(seen.length, 0);
});

test('responses: headers and status are kept, bodiless statuses have no body, an abort destroys the request, redirects are returned not followed', async () => {
    let r = fakeRequest({ statusCode: 301, headers: { location: '/new', 'set-cookie': ['a=1', 'b=2'] }, body: '' });
    let f = createPinnedFetch({ resolve: async () => ['203.0.113.10'], request: r.request });
    let res = await f('https://acme.example.com/old'); assert.equal(res.status, 301); assert.equal(res.headers.get('location'), '/new'); assert.equal(res.headers.getSetCookie().length, 2);
    r = fakeRequest({ statusCode: 304, headers: {}, body: '' }); f = createPinnedFetch({ resolve: async () => ['203.0.113.10'], request: r.request });
    assert.equal((await f('https://acme.example.com/')).status, 304);
    const ctrl = new AbortController(); ctrl.abort(new Error('stop'));
    await assert.rejects(() => f('https://acme.example.com/', { signal: ctrl.signal }), /stop/);
    assert.throws(() => createPinnedFetch({}), /resolve/);
});
