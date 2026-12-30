import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUPPORTED_LOCALES } from './locales.ts';

// Every messages/parts/<part>.<locale>.json holds the same keys as English, so no language silently falls back to English.
const request = readFileSync(new URL('./request.ts', import.meta.url), 'utf8');
const PARTS = [...(request.match(/const PARTS = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
const load = (part: string, l: string) => JSON.parse(readFileSync(new URL(`./messages/parts/${part}.${l}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
const flat = (o: Record<string, unknown>, p = ''): Record<string, string> =>
  Object.entries(o).reduce<Record<string, string>>((acc, [k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? { ...acc, ...flat(v as Record<string, unknown>, `${p}${k}.`) } : { ...acc, [`${p}${k}`]: String(v) }), {});
// ICU argument names ({name}, {week, plural, ...}); a language may use plain {week} where English uses a plural form
const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => m[1]))].sort();
const fileTokens = (s: string) => (s.match(/[\w-]*\.(?:aab|jks|keystore|p12|txt|xlsx|pptx|docx)\b|com\.\w+(?:\.\w+)*/g) ?? []).sort();
// fully translated new parts: a value may equal English only where the word is the same in that language
const STRICT = new Set(['dataDash', 'playExport']);
const SAME_OK = new Set(['dataDash.picker.dashboard']);

test('the parts list was read from request.ts', () => {
  assert.ok(PARTS.length >= 16 && PARTS.includes('dataDash') && PARTS.includes('playExport') && PARTS.includes('slides'));
});

for (const part of PARTS) {
  const en = flat(load(part, 'en'));
  for (const l of SUPPORTED_LOCALES.filter((x) => x !== 'en')) {
    test(`${part} in ${l}: same keys, placeholders and file names as English`, () => {
      const got = flat(load(part, l));
      assert.deepEqual(Object.keys(got).sort(), Object.keys(en).sort());
      for (const [k, v] of Object.entries(en)) {
        assert.deepEqual(placeholders(got[k]), placeholders(v), `${part}.${k} placeholders in ${l}`);
        assert.deepEqual(fileTokens(got[k]), fileTokens(v), `${part}.${k} file names in ${l}`);
        if (STRICT.has(part) && !SAME_OK.has(k)) assert.notEqual(got[k], v, `${l} ${k} is still English`);
      }
    });
  }
}
