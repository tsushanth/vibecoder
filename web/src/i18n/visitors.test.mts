import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUPPORTED_LOCALES } from './locales.ts';

const load = (l: string) => JSON.parse(readFileSync(new URL(`./messages/parts/visitors.${l}.json`, import.meta.url), 'utf8')) as { visitors: Record<string, unknown> };
const flat = (o: Record<string, unknown>, p = ''): Record<string, string> =>
  Object.entries(o).reduce<Record<string, string>>((acc, [k, v]) => (v && typeof v === 'object' ? { ...acc, ...flat(v as Record<string, unknown>, `${p}${k}.`) } : { ...acc, [`${p}${k}`]: String(v) }), {});
const vars = (s: string) => [...s.matchAll(/\{[^}]+\}/g)].map((m) => m[0]).sort();
const en = flat(load('en').visitors);

test('the request loader includes the visitors part', () => {
  assert.match(readFileSync(new URL('./request.ts', import.meta.url), 'utf8'), /'visitors'[,\]][^;]*as const/);
});

for (const l of SUPPORTED_LOCALES) {
  test(`visitors part in ${l}: same keys and placeholders as English, translated, vibe.track kept`, () => {
    const got = flat(load(l).visitors);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      assert.deepEqual(vars(got[k]), vars(v), `${l} ${k}`);
      if (l !== 'en') assert.notEqual(got[k], v, `${l} ${k} is still English`);
    }
    assert.match(got.noEvents, /vibe\.track\("/);
  });
}
