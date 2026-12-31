// Server errors (httpErrors.js): every 5xx is ONE backend_error with the route template; Twilio webhooks keep TwiML on a 5xx;
// reports never carry a phone number, message text, query string or the error's message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { harness, fakeBackend } from '../testlib/helpers.js';

const P = '+14255550101';
const TEXT = 'a secret todo app for my diary';

test('httpErrors.js is identical in sms-bot and deploy-server', () => {
  const a = fs.readFileSync(fileURLToPath(new URL('../httpErrors.js', import.meta.url)), 'utf8');
  const b = fs.readFileSync(fileURLToPath(new URL('../../deploy-server/httpErrors.js', import.meta.url)), 'utf8');
  assert.equal(a, b, 'sms-bot/httpErrors.js drifted from deploy-server/httpErrors.js');
});

test('a thrown inbound handler error: 500 with empty TwiML, ONE backend_error, class only (no phone, no text)', async () => {
  const be = fakeBackend();
  be.lookupUser = async (phone) => { throw new TypeError(`lookup broke for ${phone}: ${TEXT}`); };
  const h = await harness({ backend: be });
  const r = await h.say(P, TEXT);
  assert.equal(r.status, 500);
  assert.equal(r.xml, '<?xml version="1.0" encoding="UTF-8"?><Response/>');
  assert.equal(h.client.sent.length, 0);
  await new Promise((x) => setImmediate(x));
  assert.equal(h.serverReports.length, 1);
  const rep = h.serverReports[0];
  assert.equal(rep.kind, 'backend_error');
  assert.equal(rep.flow, 'POST /sms/inbound');
  assert.equal(rep.message, 'HTTP 500: TypeError');
  assert.equal(rep.context.status, '500');
  assert.match(rep.context.request_id, /^[A-Za-z0-9-]{8,64}$/);
  assert.match(rep.stack, /^\s+at /);
  const j = JSON.stringify(rep);
  for (const bad of ['4255550101', 'secret todo', 'diary', 'lookup broke']) assert.equal(j.includes(bad), false, `report carries ${bad}`);
  assert.equal(h.reports.length, 0, 'no second (flow) report for the same failure');
  await h.close();
});

test('the TwiML 5xx carries the text/xml type and a request id header', async () => {
  const be = fakeBackend();
  be.lookupUser = async () => { throw new Error('x'); };
  const h = await harness({ backend: be });
  const params = { MessageSid: 'SMx1', AccountSid: 'ACtest00000000000000000000000000', From: P, To: '+15550001111', Body: TEXT, NumMedia: '0' };
  const r = await h.post('/sms/inbound', params);
  assert.equal(r.status, 500);
  assert.match(r.type, /^text\/xml/);
  assert.equal(r.requestId, h.serverReports[0]?.context.request_id);
  await h.close();
});

test('the 503 without an auth token is reported once under its route; 403 and normal answers are not reported', async () => {
  const h = await harness({ env: { TWILIO_AUTH_TOKEN: '' } });
  const r = await h.post('/whatsapp/inbound', { MessageSid: 'SM1', From: `whatsapp:${P}`, Body: TEXT }, { sign: false });
  assert.equal(r.status, 503);
  await new Promise((x) => setImmediate(x));
  assert.equal(h.serverReports.length, 1);
  assert.equal(h.serverReports[0].flow, 'POST /whatsapp/inbound');
  assert.equal(h.serverReports[0].message, 'HTTP 503: server error response');
  await h.close();

  const h2 = await harness();
  assert.equal((await h2.post('/sms/inbound', { MessageSid: 'SM2', From: P, Body: 'HELP' }, { sign: false })).status, 403);
  assert.equal((await h2.say(P, 'HELP')).status, 200);
  assert.equal((await h2.post('/nope', {})).status, 404);
  await new Promise((x) => setImmediate(x));
  assert.equal(h2.serverReports.length, 0);
  await h2.close();
});
