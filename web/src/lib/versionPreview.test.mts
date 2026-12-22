import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchVersionBundle, versionBundlePath, versionPreviewErrorKey } from './versionPreview.ts';

const PID = '11111111-1111-4111-8111-111111111111';
const SHA = 'a'.repeat(40);

test('path: only a project id and a commit id', () => {
  assert.equal(versionBundlePath(PID, SHA), `/api/projects/${PID}/versions/${SHA}/bundle`);
  assert.throws(() => versionBundlePath(PID, '../x'));
  assert.throws(() => versionBundlePath('x', SHA));
});

test('fetch: sends the sign-in header; errors map to keys', async () => {
  let headers: Record<string, string> = {};
  let reply = new Response(JSON.stringify({ bundle: 'UEs' }), { status: 200 });
  const deps = { baseUrl: 'https://api.test', withAuth: async (h: Record<string, string>) => ({ ...h, Authorization: 'Bearer t' }), fetchImpl: (async (_u: string, i?: RequestInit) => { headers = i?.headers as Record<string, string>; return reply; }) as typeof fetch };
  assert.deepEqual(await fetchVersionBundle(deps, PID, SHA), { ok: true, bundle: 'UEs' });
  assert.equal(headers.Authorization, 'Bearer t');
  reply = new Response('{}', { status: 403 });
  assert.deepEqual(await fetchVersionBundle(deps, PID, SHA), { ok: false, errorKey: 'parity.versions.error.signIn' });
  assert.equal((await fetchVersionBundle(deps, PID, 'zz')).ok, false);
  assert.equal(versionPreviewErrorKey(503), 'parity.versions.error.unavailable');
  assert.equal(versionPreviewErrorKey(404), 'parity.versions.error.notFound');
});
