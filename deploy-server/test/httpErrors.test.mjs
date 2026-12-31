// httpErrors.js (also copied into sms-bot): one backend_error per 5xx with the route template, generic 500 with a request id for a
// thrown or rejected handler, 4xx never reported, nothing from the request (body, query, IP, headers) in a report.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHttpErrors, redact, errorLine, stackFrames, routeTemplate } from '../httpErrors.js';

async function boot(setup, opts = {}) {
  const sent = [];
  const he = createHttpErrors({ env: { FAILURE_REPORTER_KEY: 'k' }, sink: (r) => sent.push(r), ...opts });
  const app = express();
  he.wrapAsync(app);
  app.use(he.track);
  app.use(express.json({ limit: '1kb' }));
  setup(app);
  app.use(he.errorHandler);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const settle = () => new Promise((r) => setTimeout(r, 10));
  return { sent, base, settle, close: () => new Promise((r) => server.close(r)) };
}
const clean = (rep) => { const j = JSON.stringify(rep); for (const bad of ['QSECRET', 'person@example.com', 'BODYSECRET', 'my-site', '203.0.113.7']) assert.equal(j.includes(bad), false, `report carries ${bad}`); };

test('a rejected async handler (Express 4 would ignore it): generic 500 + request id, ONE report with the route template', async () => {
  const s = await boot((app) => app.post('/deploy/:subdomain', async () => { throw new Error('upload of my-site failed for person@example.com'); }));
  try {
    const r = await fetch(`${s.base}/deploy/my-site?token=QSECRET`, { method: 'POST', headers: { 'content-type': 'application/json', 'fly-client-ip': '203.0.113.7' }, body: '{"x":"BODYSECRET"}' });
    assert.equal(r.status, 500);
    const b = await r.json();
    assert.deepEqual(Object.keys(b).sort(), ['error', 'request_id']);
    assert.equal(b.error, 'Internal server error');
    assert.equal(r.headers.get('x-request-id'), b.request_id);
    await s.settle();
    assert.equal(s.sent.length, 1);
    const rep = s.sent[0];
    assert.equal(rep.kind, 'backend_error'); assert.equal(rep.platform, 'backend');
    assert.equal(rep.flow, 'POST /deploy/:subdomain');
    assert.equal(rep.message, 'HTTP 500: Error: upload of my-site failed for [email]');
    assert.deepEqual(rep.context, { status: '500', request_id: b.request_id });
    assert.match(rep.stack, /^\s+at /);
  } finally { await s.close(); }
});

test('includeMessage false (sms-bot) sends the class only; a sync throw is handled the same way', async () => {
  const s = await boot((app) => app.get('/stats', () => { throw new RangeError('person@example.com BODYSECRET'); }), { includeMessage: false });
  try {
    const r = await fetch(`${s.base}/stats?q=QSECRET`);
    assert.equal(r.status, 500);
    await s.settle();
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].message, 'HTTP 500: RangeError');
    assert.equal(s.sent[0].flow, 'GET /stats');
    clean(s.sent[0]);
  } finally { await s.close(); }
});

test('a 5xx a route answers itself is reported once, its JSON body gains a request id; route arrays and wildcards stay templates', async () => {
  const s = await boot((app) => {
    app.get('/deployments', (_req, res) => res.status(502).json({ error: 'Failed to list deployments' }));
    app.get(['/a', '/b/*'], (_req, res) => res.status(503).send('busy'));
    app.get('*', (_req, res) => res.status(504).end());
  });
  try {
    const r = await fetch(`${s.base}/deployments`);
    assert.equal(r.status, 502);
    const b = await r.json();
    assert.equal(b.error, 'Failed to list deployments'); assert.ok(b.request_id);
    await fetch(`${s.base}/b/my-site/x`);
    await fetch(`${s.base}/my-site/page.html?QSECRET=1`);
    await s.settle();
    assert.deepEqual(s.sent.map((x) => [x.flow, x.message]), [
      ['GET /deployments', 'HTTP 502: server error response'],
      ['GET /a|/b/*', 'HTTP 503: server error response'],
      ['GET *', 'HTTP 504: server error response'],
    ]);
    s.sent.forEach(clean);
  } finally { await s.close(); }
});

test('4xx answers are never reported: a route 404, an unmatched path, a body-parser 400 and 413', async () => {
  const s = await boot((app) => app.post('/deploy', (_req, res) => res.status(400).json({ error: 'Missing' })));
  try {
    assert.equal((await fetch(`${s.base}/deploy`, { method: 'POST' })).status, 400);
    assert.equal((await fetch(`${s.base}/nope`)).status, 404);
    const bad = await fetch(`${s.base}/deploy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
    assert.equal(bad.status, 400); assert.deepEqual(await bad.json(), { error: 'Bad request' });
    const big = await fetch(`${s.base}/deploy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'y'.repeat(5000) }) });
    assert.equal(big.status, 413);
    await s.settle();
    assert.equal(s.sent.length, 0);
  } finally { await s.close(); }
});

test('bodyFor picks a non-JSON 5xx body (TwiML, plain text); an error after the headers went out is reported once and the socket dropped', async () => {
  const s = await boot((app) => {
    app.post('/sms/inbound', () => { throw new Error('x'); });
    app.get('/half', async (_req, res) => { res.write('partial'); throw new Error('late'); });
  }, { bodyFor: (req) => (req.path === '/sms/inbound' ? { type: 'text/xml', body: '<Response/>' } : null) });
  try {
    const r = await fetch(`${s.base}/sms/inbound`, { method: 'POST' });
    assert.equal(r.status, 500); assert.match(r.headers.get('content-type'), /^text\/xml/); assert.equal(await r.text(), '<Response/>');
    await fetch(`${s.base}/half`).then((x) => x.text()).catch(() => null);
    await s.settle();
    assert.deepEqual(s.sent.map((x) => [x.flow, x.message]), [['POST /sms/inbound', 'HTTP 500: Error: x'], ['GET /half', 'HTTP 500: Error: late']]);
  } finally { await s.close(); }
});

test('silent without a key, under a test runner, in test/development; posts with the key and never throws when fetch fails', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('network down'); };
  for (const env of [{}, { FAILURE_REPORTER_KEY: 'k', NODE_TEST_CONTEXT: 'child' }, { FAILURE_REPORTER_KEY: 'k', NODE_ENV: 'test' }, { FAILURE_REPORTER_KEY: 'k', FAILURE_REPORTER_DISABLED: '1' }]) {
    createHttpErrors({ env, fetchImpl }).reportHttp({ method: 'GET', flow: '/x', status: 500 });
  }
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 0);
  const seen = [];
  createHttpErrors({ env: { FAILURE_REPORTER_KEY: 'kk', FLY_IMAGE_REF: 'img:7' }, fetchImpl: async (url, init) => { seen.push({ url, init }); throw new Error('down'); } }).reportHttp({ method: 'GET', flow: '/x', status: 502, requestId: 'rid-12345678' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].init.headers['X-Report-Key'], 'kk');
  assert.deepEqual(JSON.parse(seen[0].init.body), { platform: 'backend', version: 'img:7', kind: 'backend_error', flow: 'GET /x', message: 'HTTP 502: server error response', stack: '', context: { status: '502', request_id: 'rid-12345678' } });
});

test('process handlers: unhandledRejection -> backend_error and keeps going; uncaughtException -> crash, then exit 1', async () => {
  const sent = [];
  const before = { r: process.listeners('unhandledRejection'), u: process.listeners('uncaughtException') };
  let exited = null;
  createHttpErrors({ env: { FAILURE_REPORTER_KEY: 'k' }, sink: (r) => sent.push(r) }).installProcessHandlers({ exit: (c) => { exited = c; }, log: { error() {} } });
  const added = { r: process.listeners('unhandledRejection').filter((l) => !before.r.includes(l)), u: process.listeners('uncaughtException').filter((l) => !before.u.includes(l)) };
  try {
    added.r[0](new RangeError('bad range\nmore'));
    added.u[0](new TypeError('boom'));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(sent.map((x) => [x.kind, x.flow, x.message]), [
      ['backend_error', 'process unhandledRejection', 'unhandledRejection: RangeError: bad range'],
      ['crash', 'process uncaughtException', 'uncaughtException: TypeError: boom'],
    ]);
    assert.equal(exited, 1);
  } finally {
    for (const l of added.r) process.off('unhandledRejection', l);
    for (const l of added.u) process.off('uncaughtException', l);
  }
});

test('helpers: redaction, first line clipped to 200, frames only, route template', () => {
  assert.equal(redact('to +1 (425) 555-0101 / a@b.co Bearer abc.def /x?token=1'), 'to [number] / [email] Bearer [redacted] /x?[query]');
  assert.equal(redact('sid SM0123456789abcdef0123456789abcdef'), 'sid [secret]');
  assert.equal(errorLine(new Error('ab '.repeat(100))).length, 'Error: '.length + 203);
  assert.equal(errorLine(new Error('a\nb'), false), 'Error');
  assert.equal(stackFrames('nope'), '');
  assert.equal(stackFrames(new Error('person@example.com')).includes('person@'), false);
  assert.equal(routeTemplate({}), '(unmatched)');
  assert.equal(routeTemplate({ baseUrl: '/api', route: { path: '/x/:id' } }), '/api/x/:id');
});
