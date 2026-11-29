import './no-network.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCrawler, createHostPacer } from '../crawler.js';
import { MAX_ROBOTS_BYTES } from '../robots.js';
import { fakeFetch, fakeClock, publicResolve } from './fakes.mjs';

const noPace = () => createHostPacer({ sleep: async () => {} });
const stallingBody = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('<html>')); /* never closes */ } }), { status: 200, headers: { 'content-type': 'text/html' } });
const elapsed = async (fn) => { const t0 = performance.now(); const r = await fn(); return [r, performance.now() - t0]; };

test('M-5: a body that never ends is cut off at the per-request deadline (the timer is not cleared when the headers arrive)', async () => {
    const f = async (u) => (String(u).endsWith('/robots.txt') ? new Response('', { status: 404 }) : stallingBody());
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace(), timeoutMs: 150 });
    const [r, ms] = await elapsed(() => c.get('https://acme.example.com/'));
    assert.deepEqual(r, { ok: false, reason: 'fetch_failed' }); assert.ok(ms < 1500, `${ms} ms`);
});

test('M-5: a stalled robots.txt body is a "do not crawl", also within the deadline', async () => {
    const f = async () => stallingBody();
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace(), timeoutMs: 150 });
    const [r, ms] = await elapsed(() => c.get('https://acme.example.com/'));
    assert.deepEqual(r, { ok: false, reason: 'robots_disallowed' }); assert.ok(ms < 1500, `${ms} ms`);
});

test('M-5: a fetch that ignores the abort signal and never answers still ends at the deadline', async () => {
    const f = () => new Promise(() => {});
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace(), timeoutMs: 150 });
    const [r, ms] = await elapsed(() => c.get('https://acme.example.com/'));
    assert.equal(r.ok, false); assert.ok(ms < 1500, `${ms} ms`);
});

test('M-5: an overall signal (the find deadline) stops the crawl at once, including a request already in flight', async () => {
    const ctrl = new AbortController();
    const f = async (u) => (String(u).endsWith('/robots.txt') ? new Response('', { status: 404 }) : stallingBody());
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace(), timeoutMs: 10_000 });
    setTimeout(() => ctrl.abort(), 100);
    const [r, ms] = await elapsed(() => c.get('https://acme.example.com/', { signal: ctrl.signal }));
    assert.deepEqual(r, { ok: false, reason: 'deadline' }); assert.ok(ms < 1500, `${ms} ms`);
    assert.deepEqual(await c.get('https://acme.example.com/x', { signal: ctrl.signal }), { ok: false, reason: 'deadline' });
});

test('M-5: against a real socket that drips one byte a second, the request ends at the deadline (real fetch semantics)', async (t) => {
    const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); const iv = setInterval(() => res.write('a'), 1000); req.on('close', () => clearInterval(iv)); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
    const realFetch = (url, init) => globalThis.__realFetch(`http://127.0.0.1:${srv.address().port}/`, init);
    const c = createCrawler({ fetchImpl: async (u, init) => (String(u).endsWith('/robots.txt') ? new Response('', { status: 404 }) : realFetch(u, init)), resolve: publicResolve, pacer: noPace(), timeoutMs: 400 });
    const [r, ms] = await elapsed(() => c.get('https://acme.example.com/'));
    assert.equal(r.ok, false); assert.ok(ms < 2500, `${ms} ms`);
});

test('S-7: an oversize robots.txt means disallow-all (the part past the cap might contain the rule that matters)', async () => {
    const big = `User-agent: *\n${'#'.repeat(MAX_ROBOTS_BYTES + 10)}\nDisallow: /secret`;
    const f = fakeFetch({ 'https://acme.example.com/robots.txt': { body: big }, 'https://acme.example.com/': { body: 'ok' } });
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace() });
    assert.deepEqual(await c.get('https://acme.example.com/'), { ok: false, reason: 'robots_disallowed' });
});

test('S-7: a transient robots failure is not remembered for ever; a good one is cached; the cache is bounded', async () => {
    const clock = fakeClock(); let robotsStatus = 503; let robotsHits = 0;
    const f = async (u) => { if (String(u).endsWith('/robots.txt')) { robotsHits++; return new Response(robotsStatus === 200 ? 'User-agent: *\nDisallow: /nope' : '', { status: robotsStatus }); } return new Response('page', { status: 200, headers: { 'content-type': 'text/html' } }); };
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace(), now: clock.now, maxRobotsOrigins: 3 });
    assert.equal((await c.get('https://acme.example.com/')).reason, 'robots_disallowed'); assert.equal(robotsHits, 1);
    await c.get('https://acme.example.com/'); assert.equal(robotsHits, 1, 'the failure is cached briefly');
    robotsStatus = 200; clock.advance(3 * 60_000);
    assert.equal((await c.get('https://acme.example.com/')).ok, true); assert.equal(robotsHits, 2, 'after the short TTL it asks again');
    assert.equal((await c.get('https://acme.example.com/nope')).reason, 'robots_disallowed');
    await c.get('https://acme.example.com/'); assert.equal(robotsHits, 2, 'a good file is cached');
    for (const h of ['b.example.com', 'c.example.com', 'd.example.com', 'e.example.com']) await c.get(`https://${h}/`);
    const before = robotsHits; await c.get('https://acme.example.com/'); assert.equal(robotsHits, before + 1, 'the oldest origin was evicted (bound of 3)');
});

test('M-5: when a request is done the socket is released (its signal is aborted), also after the body was read in full', async () => {
    const signals = [];
    const f = async (u, init) => { signals.push(init.signal); return String(u).endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } }); };
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: noPace() });
    assert.equal((await c.get('https://acme.example.com/')).ok, true);
    assert.equal(signals.length, 2); assert.ok(signals.every((s) => s.aborted), 'every request signal was aborted once it was finished with');
});
