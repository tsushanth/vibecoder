// Central 5xx reporting (proxy-app/report.js createErrorReporter, wired in server.js `send`): one backend_error per 5xx, flow =
// METHOD + route template, x-request-id on every 5xx (and in the generic 500 body of a thrown error), nothing from the request (body, query, IP, headers) in the report.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler, routeTemplate } from '../server.js';
import { createErrorReporter, errorLine, stackFrames, redact } from '../report.js';
import { createLimiter, memoryStore } from '../../vibe-proxy/limits.js';

const APP = { id: 'app1', enabled: true, domains: [], manifest: null };
async function boot({ appStore = { get: async () => APP }, fetchImpl = async () => new Response('{}'), maxInflight } = {}) {
    const sent = [];
    const errorReport = createErrorReporter({ env: { FAILURE_REPORTER_KEY: 'k' }, sink: (r) => sent.push(r) });
    const mk = () => createLimiter({ store: memoryStore(), perIpPerMin: 100, perAppPerMin: 100, dailyCalls: 1000, dailySpendMicros: 1e6 });
    const handler = createHandler({ appStore, secretStore: { get: async () => undefined }, limiter: mk(), globalAiLimiter: mk(), meter: { record: async () => {}, now: () => Date.now() }, fetchImpl, resolve: async () => ['93.184.216.34'], openRouterKey: 'k', log: () => {}, baseDomain: 'vibebuild.cc', errorReport, maxInflight });
    const server = http.createServer(handler); await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { sent, port: server.address().port, close: () => server.close() };
}
const SECRET_BODY = 'my private prompt person@example.com';
const call = (s, path = '/app1/api?token=QUERYSECRET', body = { connector: 'nws', method: 'GET', path: '/points/1,2', note: SECRET_BODY }) =>
    fetch(`http://127.0.0.1:${s.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': '203.0.113.9' }, body: JSON.stringify(body) });
const assertClean = (report) => {
    const j = JSON.stringify(report);
    for (const bad of ['QUERYSECRET', 'private prompt', 'person@example.com', '203.0.113.9', 'app1']) assert.equal(j.includes(bad), false, `report carries ${bad}`);
};

test('a thrown handler error: ONE backend_error with the route template, generic 500 body with a request id', async () => {
    const s = await boot({ appStore: { get: async () => { throw Object.assign(new Error('select failed for person@example.com with ' + 'sk_' + 'live_' + 'abcdefghijklmnop'), { name: 'DatabaseError' }); } } });
    try {
        const r = await call(s);
        assert.equal(r.status, 500);
        const b = await r.json();
        assert.deepEqual(Object.keys(b).sort(), ['error', 'request_id']);
        assert.equal(b.error, 'internal');
        assert.equal(s.sent.length, 1);
        const rep = s.sent[0];
        assert.equal(rep.kind, 'backend_error'); assert.equal(rep.platform, 'backend');
        assert.equal(rep.flow, 'POST /:app/api');
        assert.match(rep.message, /^HTTP 500: DatabaseError: select failed for \[email\] with \[secret\]$/);
        assert.deepEqual(rep.context, { status: '500', request_id: b.request_id });
        assert.match(rep.stack, /^\s+at /); assert.equal(rep.stack.includes('select failed'), false);
        assertClean(rep);
    } finally { s.close(); }
});

test('a 5xx answered without a throw (connector timeout 504) is reported once, with its error code', async () => {
    const s = await boot({ fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } });
    try {
        const r = await call(s);
        assert.equal(r.status, 504);
        const b = await r.json();
        assert.deepEqual(b, { error: 'upstream_timeout', message: 'Upstream did not answer in time' }); // coded body keeps its shape
        assert.equal(s.sent[0]?.context.request_id, r.headers.get('x-request-id'));
        assert.equal(s.sent.length, 1);
        assert.equal(s.sent[0].flow, 'POST /:app/api');
        assert.equal(s.sent[0].message, 'HTTP 504: upstream_timeout');
        assert.equal(s.sent[0].context.status, '504');
        assertClean(s.sent[0]);
    } finally { s.close(); }
});

test('a connector\'s own 5xx passes through untouched and is reported as passed through', async () => {
    const s = await boot({ fetchImpl: async () => new Response('upstream says no', { status: 503, headers: { 'content-type': 'text/plain' } }) });
    try {
        const r = await call(s);
        assert.equal(r.status, 503);
        assert.equal(await r.text(), 'upstream says no');
        assert.ok(r.headers.get('x-request-id'));
        assert.equal(s.sent.length, 1);
        assert.equal(s.sent[0].message, 'HTTP 503: connector upstream status passed through');
    } finally { s.close(); }
});

test('the overload 503 is reported under its route template', async () => {
    const s = await boot({ maxInflight: 0 });
    try {
        const r = await call(s, '/app1/ai');
        assert.equal(r.status, 503);
        assert.equal(s.sent.length, 1);
        assert.equal(s.sent[0].flow, 'POST /:app/ai');
        assert.equal(s.sent[0].message, 'HTTP 503: overloaded');
    } finally { s.close(); }
});

test('4xx answers are never reported', async () => {
    const s = await boot({ appStore: { get: async () => null } });
    try {
        assert.equal((await call(s)).status, 404); // unknown app
        assert.equal((await call(s, '/nope')).status, 404);
        assert.equal((await fetch(`http://127.0.0.1:${s.port}/app1/api`, { method: 'POST', body: '{bad' })).status, 404);
        assert.equal(s.sent.length, 0);
    } finally { s.close(); }
});

test('route templates never carry app ids or row ids', () => {
    assert.equal(routeTemplate('/health'), '/health');
    assert.equal(routeTemplate('/my-app-42/ai/vision'), '/:app/ai/vision');
    assert.equal(routeTemplate('/my-app-42/auth/login'), '/:app/auth/login');
    assert.equal(routeTemplate('/my-app-42/notify/me'), '/:app/notify/me');
    assert.equal(routeTemplate('/admin/apps/my-app-42/secrets/OPENAI_KEY'), '/admin/apps/:app/secrets/:id');
    assert.equal(routeTemplate('/admin/apps/my-app-42'), '/admin/apps/:app');
    assert.equal(routeTemplate('/admin/whatever/x'), '/admin/(unmatched)');
    assert.equal(routeTemplate('/auth/google/callback'), '/auth/google/callback');
    assert.equal(routeTemplate('/stripe/connect/webhook'), '/stripe/connect/webhook');
    assert.equal(routeTemplate('/a/b/c/d/e'), '(unmatched)');
    assert.equal(routeTemplate('/x/123'), '(unmatched)');
});

test('the reporter: process errors and crashes, redaction, silent without a key or under a test runner', async () => {
    const sent = [];
    const r = createErrorReporter({ env: { FAILURE_REPORTER_KEY: 'k' }, sink: (x) => sent.push(x) });
    r.process('unhandledRejection', new RangeError('bad range\nsecond line'));
    r.process('jobs tick', new Error('pool timeout'), 'cron jobs_tick');
    await r.crash('uncaughtException', new TypeError('boom'));
    assert.deepEqual(sent.map((x) => [x.kind, x.flow, x.message]), [
        ['backend_error', 'process unhandledRejection', 'unhandledRejection: RangeError: bad range'],
        ['backend_error', 'cron jobs_tick', 'jobs tick: Error: pool timeout'],
        ['crash', 'process uncaughtException', 'uncaughtException: TypeError: boom'],
    ]);
    let calls = 0;
    const fetchImpl = async () => { calls++; return new Response('', { status: 202 }); };
    createErrorReporter({ env: {}, fetchImpl }).http({ method: 'GET', flow: '/x', status: 500 }); // no key
    createErrorReporter({ env: { FAILURE_REPORTER_KEY: 'k', NODE_TEST_CONTEXT: 'child-v8' }, fetchImpl }).http({ method: 'GET', flow: '/x', status: 500 });
    createErrorReporter({ env: { FAILURE_REPORTER_KEY: 'k', NODE_ENV: 'test' }, fetchImpl }).http({ method: 'GET', flow: '/x', status: 500 });
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(calls, 0);
    // posts with the key header and never throws, even when fetch does
    const seen = [];
    const live = createErrorReporter({ env: { FAILURE_REPORTER_KEY: 'kk', FLY_IMAGE_REF: 'img:1' }, fetchImpl: async (url, init) => { seen.push({ url, init }); throw new Error('network down'); } });
    live.http({ method: 'POST', flow: '/:app/ai', status: 502, requestId: 'rid-12345678' });
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].init.headers['X-Report-Key'], 'kk');
    const body = JSON.parse(seen[0].init.body);
    assert.deepEqual({ kind: body.kind, version: body.version, flow: body.flow, message: body.message, context: body.context }, { kind: 'backend_error', version: 'img:1', flow: 'POST /:app/ai', message: 'HTTP 502: server error response', context: { status: '502', request_id: 'rid-12345678' } });
    assert.equal(redact('call +1 (425) 555-0101 or a@b.co, Bearer abc.def, /x?token=1'), 'call [number] or [email], Bearer [redacted] /x?[query]');
    assert.equal(errorLine(new Error('ab '.repeat(100))).length, 'Error: '.length + 203);
    assert.equal(stackFrames('not an error'), '');
});
