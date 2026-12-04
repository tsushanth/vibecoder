import test from 'node:test';
import assert from 'node:assert/strict';
import { LOST_MS, clearChange, followChange, keepChange, landed, readChange } from './pendingChange.ts';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const sentAt = Date.parse('2026-12-04T12:17:00Z');
const change = { words: 'Make the Plus button green', sentAt };
const version = (message: string, date = '2026-12-04T12:17:25Z') => ({ message, date });

test('what was sent is kept per project until cleared, and for a day at most', () => {
  const s = memory();
  keepChange('p', 'x', sentAt, s);
  assert.deepEqual(readChange('p', sentAt + 1000, s), { words: 'x', sentAt });
  assert.equal(readChange('q', sentAt, s), null);
  clearChange('p', s);
  assert.equal(readChange('p', sentAt, s), null);
  keepChange('p', 'x', sentAt, s);
  assert.equal(readChange('p', sentAt + 25 * 3600_000, s), null);
  s.setItem('vb_change_p', 'not json');
  assert.equal(readChange('p', sentAt, s), null);
});

test('blocked storage keeps nothing and breaks nothing', () => {
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  keepChange('p', 'x', sentAt, broken); clearChange('p', broken);
  assert.equal(readChange('p', sentAt, broken), null);
  keepChange('p', 'x', sentAt, null);
  assert.equal(readChange('p', sentAt, null), null);
});

const follow = (over: { states: Array<object | Error>; history?: Array<{ message: string; date: string }> | null; age?: number; stopAfter?: number }) => {
  let t = 0; let asked = 0; let running = 0;
  const result = followChange({
    change,
    status: async () => { const s = over.states[Math.min(asked++, over.states.length - 1)]; if (s instanceof Error) throw s; return s; },
    versions: async () => (over.history === undefined ? [] : over.history),
    stopped: () => over.stopAfter !== undefined && asked > over.stopAfter,
    onRunning: () => { running++; },
    now: () => sentAt + (over.age ?? 4000) + t,
    wait: async (ms) => { t += ms; },
  });
  return result.then((news) => ({ news, running, asked }));
};

test('still running is said once, then the notes arrive', async () => {
  const r = await follow({ states: [{ state: 'running' }, { state: 'running' }, { state: 'applied', notes: { changed: 'Green.' } }] });
  assert.deepEqual(r.news, { kind: 'applied', notes: { changed: 'Green.' } });
  assert.equal(r.running, 1);
});

test('unchanged, answered and failed', async () => {
  assert.deepEqual((await follow({ states: [{ state: 'unchanged' }] })).news, { kind: 'applied', notes: { unchanged: true } });
  assert.deepEqual((await follow({ states: [{ state: 'answered', reply: 'Press Publish.' }] })).news, { kind: 'answered', reply: 'Press Publish.' });
  assert.deepEqual((await follow({ states: [{ state: 'failed' }] })).news, { kind: 'failed' });
});

test('a server that no longer knows is checked against the version history', async () => {
  const history = [version('Tweak: Make the Plus button green')];
  for (const s of [{ state: 'unknown' }, { state: 'failed' }, new Error('404')]) assert.deepEqual((await follow({ states: [s], history })).news, { kind: 'applied', notes: null });
  const lost = await follow({ states: [{ state: 'unknown' }] });
  assert.deepEqual(lost.news, { kind: 'failed' });
  assert.ok(lost.asked >= (LOST_MS - 4000) / 5000);
  assert.deepEqual((await follow({ states: [new Error('offline')], history: null, age: LOST_MS })).news, { kind: 'unconfirmed' });
});

test('leaving the page stops the following', async () => {
  assert.deepEqual((await follow({ states: [{ state: 'running' }], stopAfter: 1 })).news, { kind: 'stopped' });
});

test('only a version made by these words after they were sent counts', () => {
  assert.equal(landed([version('Tweak: Make the Plus button green')], change), true);
  for (const v of [version('Tweak: Make the Plus button green', '2026-12-04T11:00:00Z'), version('Tweak: Make the Reset button green'), version('Initial commit')]) assert.equal(landed([v], change), false);
});
