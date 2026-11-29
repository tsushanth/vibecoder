import test from 'node:test';
import assert from 'node:assert/strict';
import { currentVia, viaHeaders, VIA_TTL_MS } from './returnVia.ts';

const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

test('a known campaign in the address is used and remembered; later pages without it still carry it for 30 minutes', () => {
  const s = mem();
  assert.equal(currentVia('?vb_via=lapsed_visits', s, 1000), 'lapsed_visits');
  assert.equal(currentVia('', s, 1000 + VIA_TTL_MS - 1), 'lapsed_visits');
  assert.equal(currentVia('', s, 1000 + VIA_TTL_MS), null);
});

test('anything that is not a known campaign is ignored, and nothing is remembered for it', () => {
  const s = mem();
  for (const bad of ['?vb_via=evil', '?vb_via=https://x.test', '?vb_via=jane@example.com', '?vb_via=', '?other=lapsed_visits', '?vb_via=lapsed_visits%20']) assert.equal(currentVia(bad, s, 1), null, bad);
  assert.equal(s.m.size, 0);
  s.m.set('vb_via', 'not json'); assert.equal(currentVia('', s, 1), null);
  s.m.set('vb_via', JSON.stringify({ c: 'evil', t: 1 })); assert.equal(currentVia('', s, 2), null);
});

test('blocked storage: the address still works for this page, and nothing throws', () => {
  const blocked = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.equal(currentVia('?vb_via=lapsed_edit', blocked, 1), 'lapsed_edit');
  assert.equal(currentVia('', blocked, 1), null);
  assert.equal(currentVia('?vb_via=lapsed_edit', null, 1), 'lapsed_edit');
});

test('outside a browser there are no extra headers', () => {
  assert.deepEqual(viaHeaders(), {});
});
