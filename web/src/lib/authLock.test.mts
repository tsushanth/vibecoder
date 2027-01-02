import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GoTrueClient, navigatorLock } from '@supabase/auth-js';
import { createRecoveringLock, type LockManagerLike } from './authLock.ts';

// Node ships the same Web Locks API as the browser (navigator.locks), so these run the real lock behaviour.
const locks = navigator.locks as unknown as LockManagerLike;
const quiet = () => {};
let n = 0;
const uniqueName = () => `lock:test-${process.pid}-${++n}`;

// A lock someone took and never gave back (the orphaned lock behind the web_error report).
function orphan(name: string) {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  // When it is taken over, the Web Locks API rejects this request with AbortError.
  locks.request(name, { mode: 'exclusive' }, () => held).catch(() => {});
  return release;
}

function authClient(storageKey: string, lock: unknown) {
  const store = new Map<string, string>();
  return new GoTrueClient({
    url: 'http://127.0.0.1:9/auth/v1',
    storageKey,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    autoRefreshToken: false,
    persistSession: true,
    detectSessionInUrl: false,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    lock: lock as any,
    lockAcquireTimeout: 150,
  });
}

test('the library default lock fails sign-in when the login lock is orphaned (the reported error)', async () => {
  const key = `sb-default-${process.pid}-auth-token`;
  const release = orphan(`lock:${key}`);
  try {
    const client = authClient(key, navigatorLock);
    await assert.rejects(client.getSession(), /Acquiring an exclusive Navigator LockManager lock .* timed out waiting 150ms/);
  } finally { release(); }
});

test('with the recovering lock, getSession and onAuthStateChange still finish when the login lock is orphaned', async () => {
  const key = `sb-recover-${process.pid}-auth-token`;
  const release = orphan(`lock:${key}`);
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    const client = authClient(key, createRecoveringLock(() => locks, quiet));
    const { data, error } = await client.getSession();
    assert.equal(error, null);
    assert.equal(data.session, null);
    const initial = await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no INITIAL_SESSION event')), 2000);
      client.onAuthStateChange((event) => { if (event === 'INITIAL_SESSION') { clearTimeout(t); resolve(event); } });
    });
    assert.equal(initial, 'INITIAL_SESSION');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(unhandled, []);
  } finally { release(); process.off('unhandledRejection', onUnhandled); }
});

test('runs fn under the lock when it is free, and keeps calls exclusive', async () => {
  const lock = createRecoveringLock(() => locks, quiet);
  const name = uniqueName();
  const order: string[] = [];
  let release!: () => void;
  const first = lock(name, 1000, async () => { order.push('a-start'); await new Promise<void>((r) => { release = r; }); order.push('a-end'); return 'a'; });
  await new Promise((r) => setTimeout(r, 10));
  const second = lock(name, 1000, async () => { order.push('b'); return 'b'; });
  await new Promise((r) => setTimeout(r, 10));
  release();
  assert.deepEqual(await Promise.all([first, second]), ['a', 'b']);
  assert.deepEqual(order, ['a-start', 'a-end', 'b']);
});

test('takes an orphaned lock over after the timeout and warns, instead of throwing', async () => {
  const warnings: string[] = [];
  const lock = createRecoveringLock(() => locks, (m) => warnings.push(m));
  const name = uniqueName();
  const release = orphan(name);
  try {
    assert.equal(await lock(name, 100, async () => 'ran'), 'ran');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /not released within 100ms/);
  } finally { release(); }
});

test('a caller whose lock is taken over gets its own result, not an AbortError', async () => {
  const lock = createRecoveringLock(() => locks, quiet);
  const name = uniqueName();
  let finish!: (v: string) => void;
  const slow = lock(name, 1000, () => new Promise<string>((r) => { finish = r; }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(await lock(name, 50, async () => 'second'), 'second');
  finish('first');
  assert.equal(await slow, 'first');
});

test('timeout 0 on a busy lock fails at once with an auth-js lock timeout error', async () => {
  const lock = createRecoveringLock(() => locks, quiet);
  const name = uniqueName();
  const release = orphan(name);
  try {
    await assert.rejects(lock(name, 0, async () => 'x'), (e: { isAcquireTimeout?: boolean }) => e.isAcquireTimeout === true);
  } finally { release(); }
});

test('an error from fn reaches the caller unchanged and is not retried', async () => {
  const lock = createRecoveringLock(() => locks, quiet);
  let calls = 0;
  const boom = Object.assign(new Error('aborted fetch'), { name: 'AbortError' });
  await assert.rejects(lock(uniqueName(), 100, async () => { calls++; throw boom; }), (e) => e === boom);
  assert.equal(calls, 1);
});

test('without Web Locks (not a browser) it just runs fn', async () => {
  const lock = createRecoveringLock(() => undefined, quiet);
  assert.equal(await lock('x', 100, async () => 7), 7);
});

test('the web Supabase client uses the recovering lock', () => {
  const src = readFileSync(new URL('./supabase.ts', import.meta.url), 'utf8');
  assert.match(src, /createBrowserClient\([^)]*auth:\s*\{\s*lock:\s*browserAuthLock\s*\}/);
});
