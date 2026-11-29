import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPrompt, promptSourceFields, savePendingChip, takePendingChip, clearPendingChip, PENDING_CHIP_KEY, PENDING_CHIP_TTL_MS, countChipTap, type ChipPick } from './promptSource.ts';
import { CHIP_LOCALES } from './localeChips.ts';

const chip: ChipPick = { id: 'es419_orders', prompt: CHIP_LOCALES.es419.chips[0].prompt };

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), _m: m };
}

test('classifyPrompt: exact text is a chip, same words with changes is an edited chip, anything else is typed', () => {
  assert.equal(classifyPrompt(chip.prompt, chip), 'chip');
  assert.equal(classifyPrompt(`  ${chip.prompt}\n`, chip), 'chip', 'surrounding whitespace does not matter');
  assert.equal(classifyPrompt(`${chip.prompt} Con fotos de cada producto.`, chip), 'edited-chip');
  assert.equal(classifyPrompt(chip.prompt.replace('pedidos', 'encargos').replace('negocio', 'taller'), chip), 'edited-chip');
  assert.equal(classifyPrompt('Una app para mi gimnasio con rutinas y pagos mensuales', chip), 'typed', 'chip tapped, then replaced');
  assert.equal(classifyPrompt('', chip), 'typed');
  assert.equal(classifyPrompt('build me a todo app', null), 'typed');
  assert.equal(classifyPrompt('build me a todo app', undefined), 'typed');
  assert.equal(classifyPrompt(chip.prompt, null), 'typed', 'no chip tapped: typed, even if the text is identical (pasted)');
});

test('classifyPrompt: the overlap line is half of the chip\'s distinct words', () => {
  const c: ChipPick = { id: 'en_orders', prompt: 'alpha beta gamma delta' };
  assert.equal(classifyPrompt('alpha beta zzz', c), 'edited-chip'); // 2 of 4
  assert.equal(classifyPrompt('alpha zzz', c), 'typed'); // 1 of 4
  assert.equal(classifyPrompt('Alpha, BETA!', c), 'edited-chip', 'case and punctuation ignored');
  assert.equal(classifyPrompt('anything', { id: 'x', prompt: '   ' }), 'typed');
});

test('classifyPrompt works in Arabic and Devanagari (words are letters, not spaces-and-ASCII)', () => {
  const ar = CHIP_LOCALES.ar.chips[2];
  assert.equal(classifyPrompt(ar.prompt, { id: ar.id, prompt: ar.prompt }), 'chip');
  assert.equal(classifyPrompt(ar.prompt + ' مع تذكير', { id: ar.id, prompt: ar.prompt }), 'edited-chip');
  assert.equal(classifyPrompt('تطبيق لحجز ملعب كرة قدم', { id: ar.id, prompt: ar.prompt }), 'typed');
  const hi = CHIP_LOCALES.hi.chips[0];
  assert.equal(classifyPrompt(hi.prompt, hi), 'chip');
  assert.equal(classifyPrompt(hi.prompt.replace('दुकान', 'ढाबे'), hi), 'edited-chip');
});

test('promptSourceFields: flag off sends nothing at all; flag on sends the source and, for a chip, its id', () => {
  assert.deepEqual(promptSourceFields(chip.prompt, chip, false), {});
  assert.deepEqual(promptSourceFields('x', null, false), {});
  assert.deepEqual(promptSourceFields(chip.prompt, chip, true), { promptSource: 'chip', chipId: 'es419_orders' });
  assert.deepEqual(promptSourceFields(`${chip.prompt} y mas`, chip, true), { promptSource: 'edited-chip', chipId: 'es419_orders' });
  assert.deepEqual(promptSourceFields('otra cosa completamente distinta', chip, true), { promptSource: 'typed' }, 'typed carries no chip id');
  assert.deepEqual(promptSourceFields('typed idea', null, true), { promptSource: 'typed' });
  // the default is the build-time flag, which is off here
  assert.deepEqual(promptSourceFields(chip.prompt, chip), {});
});

test('promptSourceFields never includes the prompt text or the chip text', () => {
  const out = JSON.stringify(promptSourceFields(chip.prompt, chip, true));
  assert.ok(!out.includes('pedidos'));
  assert.deepEqual(Object.keys(JSON.parse(out)).sort(), ['chipId', 'promptSource']);
});

test('pending chip: saved in both stores, taken once, gone afterwards', () => {
  const stores = { session: mem(), local: mem() };
  savePendingChip(chip, stores, 1000);
  assert.ok(stores.session._m.has(PENDING_CHIP_KEY) && stores.local._m.has(PENDING_CHIP_KEY));
  assert.deepEqual(takePendingChip(stores, 2000), chip);
  assert.equal(stores.session._m.size + stores.local._m.size, 0);
  assert.equal(takePendingChip(stores, 2000), null);
});

test('pending chip: falls back to local storage, ignores stale, future, malformed and null', () => {
  const s1 = { session: mem(), local: mem() };
  savePendingChip(chip, s1, 1000);
  s1.session._m.clear(); // another tab after OAuth: session storage is empty
  assert.deepEqual(takePendingChip(s1, 5000), chip);

  const s2 = { session: mem(), local: mem() };
  savePendingChip(chip, s2, 1000);
  assert.equal(takePendingChip(s2, 1000 + PENDING_CHIP_TTL_MS + 1), null, 'older than 24 hours');

  const s3 = { session: mem(), local: mem() };
  savePendingChip(chip, s3, 10_000_000);
  assert.equal(takePendingChip(s3, 1000), null, 'a time far in the future is not trusted');

  for (const raw of ['not json', '{}', '{"t":"x","id":1,"p":2}', 'null', '[]']) {
    const s = { session: mem(), local: mem() };
    s.session.setItem(PENDING_CHIP_KEY, raw);
    assert.equal(takePendingChip(s, 1000), null, raw);
  }
  const s4 = { session: mem(), local: mem() };
  savePendingChip(chip, s4, 1000);
  savePendingChip(null, s4, 1000);
  assert.equal(takePendingChip(s4, 1500), null, 'saving null clears');
});

test('pending chip: blocked or throwing storage never throws', () => {
  const boom = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  assert.doesNotThrow(() => savePendingChip(chip, { session: boom, local: boom }));
  assert.equal(takePendingChip({ session: boom, local: boom }), null);
  assert.doesNotThrow(() => clearPendingChip({ session: null, local: undefined }));
});

test('countChipTap sends only the chip id and the language code, and is a no-op without a counter', () => {
  const calls: unknown[] = [];
  assert.equal(countChipTap('ar_booking', 'ar', (name, opts) => calls.push([name, opts])), true);
  assert.deepEqual(calls, [['Chip Tap', { props: { chip_id: 'ar_booking', lang: 'ar' } }]]);
  assert.equal(countChipTap('ar_booking', 'ar', null), false);
  assert.equal(countChipTap('ar_booking', 'ar', () => { throw new Error('x'); }), false);
  assert.equal(countChipTap('ar_booking', 'ar'), false, 'no window in node');
});

test('landing arm travels with the pending chip: saved with or without a chip, taken once, only the two arms accepted', async () => {
  const { savePendingLanding, takePendingLanding } = await import('./promptSource.ts');
  const stores = { session: mem(), local: mem() };
  savePendingLanding({ chip, arm: 'chips' }, stores, 1000);
  assert.deepEqual(takePendingLanding(stores, 2000), { chip, arm: 'chips' });
  assert.deepEqual(takePendingLanding(stores, 2000), { chip: null, arm: null });
  savePendingLanding({ chip: null, arm: 'control' }, stores, 1000);
  assert.deepEqual(takePendingLanding(stores, 2000), { chip: null, arm: 'control' });
  savePendingLanding({ chip: null, arm: null }, stores, 1000);
  assert.equal(stores.session._m.size + stores.local._m.size, 0, 'nothing to remember: nothing stored');
  stores.session.setItem(PENDING_CHIP_KEY, JSON.stringify({ t: 1000, arm: 'treatment' }));
  assert.deepEqual(takePendingLanding(stores, 2000), { chip: null, arm: null });
  stores.session.setItem(PENDING_CHIP_KEY, JSON.stringify({ t: 1000, id: 'x', arm: 'chips' }));
  assert.deepEqual(takePendingLanding(stores, 2000), { chip: null, arm: 'chips' }, 'a chip without text is dropped, the arm is kept');
  savePendingLanding({ chip, arm: 'chips' }, stores, 1000);
  assert.deepEqual(takePendingLanding(stores, 1000 + PENDING_CHIP_TTL_MS + 1), { chip: null, arm: null });
});

test('promptSourceFields adds landingArm only with the flag on and a known arm', () => {
  assert.deepEqual(promptSourceFields('x', null, false, 'chips'), {});
  assert.deepEqual(promptSourceFields('x', null, true, 'control'), { promptSource: 'typed', landingArm: 'control' });
  assert.deepEqual(promptSourceFields(chip.prompt, chip, true, 'chips'), { promptSource: 'chip', chipId: 'es419_orders', landingArm: 'chips' });
  assert.deepEqual(promptSourceFields('x', null, true, null), { promptSource: 'typed' });
});

test('countChipSetShown sends the set, the language code and the arm, nothing else', async () => {
  const { countChipSetShown } = await import('./promptSource.ts');
  const calls: unknown[] = [];
  assert.equal(countChipSetShown('ar', 'ar', 'control', (n, o) => calls.push([n, o])), true);
  assert.deepEqual(calls, [['Chip Set Shown', { props: { chip_set: 'ar', lang: 'ar', arm: 'control' } }]]);
  assert.equal(countChipSetShown('ar', 'ar', 'chips', null), false);
});
