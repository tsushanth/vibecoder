import test from 'node:test';
import assert from 'node:assert/strict';
import { createKnowledgeClient, knowledgeErrorKey, KNOWLEDGE_MAX } from './knowledge.ts';

const PID = '11111111-1111-4111-8111-111111111111';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test('errors map to keys, never server text', () => {
  assert.equal(knowledgeErrorKey(401), 'parity.knowledge.error.signIn');
  assert.equal(knowledgeErrorKey(400, 'prompt_url'), 'parity.knowledge.error.url');
  assert.equal(knowledgeErrorKey(400, 'knowledge_secret'), 'parity.knowledge.error.secret');
  assert.equal(knowledgeErrorKey(500), 'parity.knowledge.error.unknown');
});

test('read and save send the sign-in header and the owner id; 404 hides the section', async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  let reply = json(200, { knowledge: 'Use British spelling.' });
  const client = createKnowledgeClient({ baseUrl: 'https://api.test', withAuth: async (h) => ({ ...h, Authorization: 'Bearer t' }), fetchImpl: (async (url: string, init?: RequestInit) => { seen.push({ url, init }); return reply; }) as typeof fetch });
  assert.deepEqual(await client.read(PID, 'u 1'), { ok: true, knowledge: 'Use British spelling.' });
  assert.equal(seen[0].url, `https://api.test/api/projects/${PID}/knowledge?userId=u%201`);
  assert.equal((seen[0].init?.headers as Record<string, string>).Authorization, 'Bearer t');
  reply = json(200, { knowledge: 'x' });
  await client.save(PID, 'u1', 'x');
  assert.equal(seen[1].init?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(seen[1].init?.body)), { userId: 'u1', knowledge: 'x' });
  reply = json(404, {});
  assert.equal((await client.read(PID, 'u1') as { hidden?: boolean }).hidden, true);
  assert.equal((await client.save(PID, 'u1', 'y'.repeat(KNOWLEDGE_MAX + 1)) as { errorKey: string }).errorKey, 'parity.knowledge.error.tooLong');
  const n = seen.length;
  assert.equal((await client.read('../x', 'u1')).ok, false);
  assert.equal(seen.length, n, 'a bad id is never fetched');
});
