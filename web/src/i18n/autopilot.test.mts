import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUPPORTED_LOCALES } from './locales.ts';

const load = (l: string) => JSON.parse(readFileSync(new URL(`./messages/parts/autopilot.${l}.json`, import.meta.url), 'utf8')) as { autopilot: Record<string, unknown> };
const flat = (o: Record<string, unknown>, p = ''): Record<string, string> =>
  Object.entries(o).reduce<Record<string, string>>((acc, [k, v]) => (v && typeof v === 'object' ? { ...acc, ...flat(v as Record<string, unknown>, `${p}${k}.`) } : { ...acc, [`${p}${k}`]: String(v) }), {});
const vars = (s: string) => [...s.matchAll(/\{[^}]+\}/g)].map((m) => m[0]).sort();
const en = flat(load('en').autopilot);
const BRAND = new Set(['title']); // "Autopilot" is the feature's name in every language

test('the request loader includes the autopilot part', () => {
  assert.match(readFileSync(new URL('./request.ts', import.meta.url), 'utf8'), /'autopilot'[,\]][^;]*as const/);
});

test('every status, risk, goal and error the card can show has English words', () => {
  for (const k of ['status.proposed', 'status.making', 'status.made', 'status.skipped', 'status.expired', 'status.failed', 'status.reverted', 'status.measured', 'risk.copy', 'risk.layout', 'risk.feature', 'goal.visitors', 'goal.signups', 'goal.returning', 'errors.generic', 'result.tooFew', 'result.early', 'result.clear', 'result.pending'])
    assert.ok(en[k], k);
  assert.match(en['result.tooFew'], /Too few visitors to tell/);
  assert.doesNotMatch(en['result.tooFew'], /\{percent\}/, 'no percentage with too few visitors');
});

for (const l of SUPPORTED_LOCALES) {
  test(`autopilot part in ${l}: same keys and placeholders as English, translated`, () => {
    const got = flat(load(l).autopilot);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      assert.deepEqual(vars(got[k]), vars(v), `${l} ${k}`);
      if (l !== 'en' && !BRAND.has(k)) assert.notEqual(got[k], v, `${l} ${k} is still English`);
    }
  });
}
