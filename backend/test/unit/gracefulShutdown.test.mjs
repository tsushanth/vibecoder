import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { drainServer, drainMsFrom, DEFAULT_DRAIN_MS } from '../../lib/gracefulShutdown.js';

function listen(handler) {
    const server = http.createServer(handler);
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function get(port, path = '/') {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.on('error', reject);
    });
}

test('a request in flight when the deploy signal comes still gets its answer (29 Dec export 502)', async () => {
    const server = await listen((req, res) => setTimeout(() => res.end('apk ready'), 300));
    const { port } = server.address();
    const inFlight = get(port);
    await new Promise((r) => setTimeout(r, 50)); // the request has reached the server
    let flushed = false;
    const drained = drainServer(server, { drainMs: 5_000, flush: async () => { flushed = true; }, log: () => {} });
    const res = await inFlight;
    assert.equal(res.status, 200);
    assert.equal(res.body, 'apk ready');
    assert.equal(await drained, 'drained');
    assert.equal(flushed, true);
});

test('no new connections are taken once draining starts', async () => {
    const server = await listen((req, res) => setTimeout(() => res.end('ok'), 200));
    const { port } = server.address();
    const inFlight = get(port);
    await new Promise((r) => setTimeout(r, 50));
    const drained = drainServer(server, { drainMs: 5_000, log: () => {} });
    await assert.rejects(get(port), /ECONNREFUSED|ECONNRESET/);
    await inFlight;
    assert.equal(await drained, 'drained');
});

test('a request that outlives the cap is closed and shutdown still finishes, flush included', async () => {
    const server = await listen(() => { /* never answers, like a stuck stream */ });
    const { port } = server.address();
    const stuck = get(port).catch((e) => e);
    await new Promise((r) => setTimeout(r, 50));
    let flushed = false;
    const reason = await drainServer(server, { drainMs: 200, flush: async () => { flushed = true; }, log: () => {} });
    assert.equal(reason, 'timeout');
    assert.equal(flushed, true);
    assert.ok((await stuck) instanceof Error);
});

test('a failing flush does not stop the exit', async () => {
    const server = await listen((req, res) => res.end('ok'));
    const reason = await drainServer(server, { drainMs: 1_000, flush: async () => { throw new Error('db down'); }, log: () => {} });
    assert.equal(reason, 'drained');
});

test('drain cap: default 170 s, under fly.toml kill_timeout 180 s; env override; junk falls back', async () => {
    assert.equal(DEFAULT_DRAIN_MS, 170_000);
    assert.equal(drainMsFrom({}), 170_000);
    assert.equal(drainMsFrom({ SHUTDOWN_DRAIN_MS: '30000' }), 30_000);
    assert.equal(drainMsFrom({ SHUTDOWN_DRAIN_MS: 'abc' }), 170_000);
    assert.equal(drainMsFrom({ SHUTDOWN_DRAIN_MS: '-1' }), 170_000);
    const { readFileSync } = await import('node:fs');
    const toml = readFileSync(new URL('../../fly.toml', import.meta.url), 'utf8');
    const kill = Number(toml.match(/^kill_timeout\s*=\s*(\d+)/m)?.[1]);
    assert.ok(kill * 1000 > DEFAULT_DRAIN_MS, 'kill_timeout must leave room for the drain');
    assert.match(toml, /strategy\s*=\s*"bluegreen"/);
    // top-level keys: they must come before the first table, or TOML puts them inside it
    assert.ok(toml.indexOf('kill_timeout') < toml.indexOf('\n['), 'kill_timeout must be a top-level key');
});
