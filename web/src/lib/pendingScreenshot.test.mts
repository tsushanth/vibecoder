import test from 'node:test';
import assert from 'node:assert/strict';
import {
  savePendingScreenshot, takePendingScreenshot, clearPendingScreenshot,
  PENDING_SCREENSHOT_TTL_MS, PENDING_SCREENSHOT_KEY, PENDING_NOTE_MAX, type PendingBackend,
} from './pendingScreenshot.ts';

function backend(opts: { throwsOnPut?: boolean; throwsOnGet?: boolean } = {}) {
  const m = new Map<string, never>();
  const b: PendingBackend & { m: Map<string, unknown> } = {
    m: m as Map<string, unknown>,
    async put(k, v) { if (opts.throwsOnPut) throw new Error('blocked'); (m as Map<string, unknown>).set(k, v); },
    async get(k) { if (opts.throwsOnGet) throw new Error('blocked'); return ((m as Map<string, unknown>).get(k) as never) ?? null; },
    async del(k) { m.delete(k); },
  };
  return b;
}

test('a saved picture is read back once, with its note, and then gone from every place', async () => {
  const a = backend(), b = backend();
  assert.equal(await savePendingScreenshot({ image: 'AAAA', note: '  dark mode ' }, [a, b], 1000), true);
  assert.deepEqual(await takePendingScreenshot([a, b], 2000), { image: 'AAAA', note: 'dark mode' });
  assert.equal(await takePendingScreenshot([a, b], 2000), null);
  assert.equal(a.m.size + b.m.size, 0);
});

test('a copy older than 24 hours is ignored and removed', async () => {
  const a = backend();
  await savePendingScreenshot({ image: 'AAAA', note: '' }, [a], 1000);
  assert.equal(await takePendingScreenshot([a], 1000 + PENDING_SCREENSHOT_TTL_MS + 1), null);
  assert.equal(a.m.size, 0);
  await savePendingScreenshot({ image: 'AAAA', note: '' }, [a], 1000);
  assert.deepEqual(await takePendingScreenshot([a], 1000 + PENDING_SCREENSHOT_TTL_MS - 1), { image: 'AAAA', note: '' });
});

test('when one place is blocked the other still carries the picture', async () => {
  const blocked = backend({ throwsOnPut: true, throwsOnGet: true }), ok = backend();
  assert.equal(await savePendingScreenshot({ image: 'BBBB', note: '' }, [ok, blocked], 1000), true);
  assert.deepEqual(await takePendingScreenshot([ok, blocked], 1500), { image: 'BBBB', note: '' });
});

test('when every place is blocked, saving says so and nothing throws', async () => {
  const blocked = backend({ throwsOnPut: true, throwsOnGet: true });
  assert.equal(await savePendingScreenshot({ image: 'CCCC', note: '' }, [blocked], 1000), false);
  assert.equal(await takePendingScreenshot([blocked], 1500), null);
});

test('an empty picture is not saved; a long note is cut', async () => {
  const a = backend();
  assert.equal(await savePendingScreenshot({ image: '', note: 'x' }, [a], 1000), false);
  await savePendingScreenshot({ image: 'AAAA', note: 'y'.repeat(2000) }, [a], 1000);
  const got = await takePendingScreenshot([a], 1001);
  assert.equal(got?.note.length, PENDING_NOTE_MAX);
});

test('a malformed or future-dated record is ignored', async () => {
  const a = backend();
  a.m.set(PENDING_SCREENSHOT_KEY, { image: 5, note: '', t: 1000 });
  assert.equal(await takePendingScreenshot([a], 2000), null);
  a.m.set(PENDING_SCREENSHOT_KEY, { image: 'AAAA', note: '', t: 10_000_000 });
  assert.equal(await takePendingScreenshot([a], 2000), null);
});

test('clearing removes a kept picture without using it', async () => {
  const a = backend();
  await savePendingScreenshot({ image: 'AAAA', note: '' }, [a], 1000);
  await clearPendingScreenshot([a]);
  assert.equal(a.m.size, 0);
});
