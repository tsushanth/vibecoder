import test from 'node:test';
import assert from 'node:assert/strict';
import { armForId, landingArm, hash32, ANON_ID_KEY, tapOnce } from './landingArm.ts';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), _m: m };
}

test('armForId is deterministic and splits about half and half over random ids', () => {
  assert.equal(armForId('abc'), armForId('abc'));
  assert.equal(hash32('abc'), hash32('abc'));
  let chips = 0;
  const N = 4000;
  for (let i = 0; i < N; i++) {
    const id = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    if (armForId(id) === 'chips') chips++;
  }
  assert.ok(chips / N > 0.46 && chips / N < 0.54, `chips share ${chips / N}`);
});

test('armForId only ever answers chips or control, whatever the id', () => {
  for (const id of ['', ' ', '0', 'ñ', '😀', 'x'.repeat(10000), '__proto__']) assert.ok(['chips', 'control'].includes(armForId(id)), id);
});

test('landingArm: a visitor gets one stored random id and the same arm every visit; the arm itself is not stored', () => {
  const store = mem();
  const a = landingArm(store, () => 'deadbeefdeadbeef');
  assert.equal(store._m.get(ANON_ID_KEY), 'deadbeefdeadbeef');
  for (let i = 0; i < 5; i++) assert.equal(landingArm(store, () => 'other0000other000'), a, 'the stored id wins over a new random one');
  assert.equal(a, armForId('deadbeefdeadbeef'));
  for (const v of store._m.values()) assert.ok(!/^(chips|control)$/.test(v));
});

test('landingArm: blocked or throwing storage means control, never a coin flip per page view', () => {
  const boom = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  for (let i = 0; i < 20; i++) assert.equal(landingArm(boom, () => `id${i}`), 'control');
  assert.equal(landingArm(null, () => 'x'), 'control');
  const readOnly = { getItem: () => null, setItem: () => { throw new Error('full'); } };
  assert.equal(landingArm(readOnly, () => 'id1'), 'control', 'an id that cannot be kept would change next visit');
});

test('landingArm: a stored id that is not an id (edited by hand) is replaced', () => {
  const store = mem();
  store.setItem(ANON_ID_KEY, '<script>'); 
  const arm = landingArm(store, () => 'aaaabbbbccccdddd');
  assert.equal(store._m.get(ANON_ID_KEY), 'aaaabbbbccccdddd');
  assert.equal(arm, armForId('aaaabbbbccccdddd'));
});

test('tapOnce: one report per chip per page view', () => {
  const once = tapOnce();
  assert.equal(once('es419_orders'), true);
  assert.equal(once('es419_orders'), false);
  assert.equal(once('es419_prices'), true);
  assert.equal(once('es419_orders'), false);
  assert.equal(tapOnce()('es419_orders'), true, 'a new page view starts again');
});
