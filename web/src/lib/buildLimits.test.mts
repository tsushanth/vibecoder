import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBuildLimits, buildLimitsLine, loadBuildLimits } from './buildLimits.ts';

test('parses the contract body', () => {
  assert.deepEqual(parseBuildLimits({ builds: { used: 1, limit: 30, left: 29, resetsAt: '2026-12-17T00:00:00Z' }, changesPerProject: 50, allFree: true }), { used: 1, limit: 30, left: 29 });
  assert.deepEqual(parseBuildLimits({ builds: { used: 33, limit: 30 } }), { used: 33, limit: 30, left: 0 });
});

test('no daily cap, errors and malformed bodies hide the line', () => {
  for (const b of [null, {}, { builds: null }, { builds: { used: 1, limit: null, left: null } }, { builds: { used: -1, limit: 30 } }, { builds: { used: 1, limit: 0 } }, { error: 'limits_unavailable' }]) assert.equal(parseBuildLimits(b), null);
});

test('the line says how many are left, or that none are left today', () => {
  assert.deepEqual(buildLimitsLine({ used: 1, limit: 30, left: 29 }), { key: 'buildsLeft', values: { left: 29, limit: 30 } });
  assert.deepEqual(buildLimitsLine({ used: 30, limit: 30, left: 0 }), { key: 'buildsNone', values: { limit: 30 } });
});

test('every locale has both strings with their placeholders', async () => {
  const fs = await import('node:fs');
  for (const loc of ['en', 'de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-HK', 'zh-TW']) {
    const c = JSON.parse(fs.readFileSync(new URL(`../i18n/messages/parts/create.${loc}.json`, import.meta.url), 'utf8')).create.composer;
    assert.match(c.buildsLeft, /\{left\}/, loc); assert.match(c.buildsLeft, /\{limit\}/, loc);
    assert.equal(typeof c.buildsNone, 'string', loc);
  }
});

test('loadBuildLimits swallows errors', async () => {
  assert.equal(await loadBuildLimits(async () => { throw new Error('x'); }), null);
  assert.deepEqual(await loadBuildLimits(async (p) => { assert.equal(p, '/api/me/build-limits'); return { builds: { used: 0, limit: 30, left: 30 } }; }), { used: 0, limit: 30, left: 30 });
});
