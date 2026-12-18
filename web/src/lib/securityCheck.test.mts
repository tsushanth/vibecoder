import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSecurityCheck, findingKey, appLinkFor, exploreKey, loadSecurityCheck, FINDING_KINDS } from './securityCheck.ts';

test('parses findings into known kinds, fixed order, no duplicates; unknown kinds are dropped', () => {
  assert.deepEqual(parseSecurityCheck({ findings: [], checked: true }), { findings: [] });
  assert.deepEqual(parseSecurityCheck({ checked: true, findings: [{ kind: 'anyone_can_delete', file: null }, { kind: 'public_admin', file: 'index.html' }, { kind: 'public_admin', file: 'a.js' }, { kind: 'brand_new' }] }),
    { findings: ['public_admin', 'anyone_can_delete'] });
});

test('anything but a completed check is null (no security line)', () => {
  for (const b of [null, 'x', [], {}, { findings: [] }, { checked: false, findings: [] }, { checked: true, findings: 'no' }, { error: 'check_unavailable' }]) assert.equal(parseSecurityCheck(b), null);
});

test('every finding kind has a translation key in apps.publish', async () => {
  const fs = await import('node:fs');
  for (const loc of ['en', 'de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-HK', 'zh-TW']) {
    const p = JSON.parse(fs.readFileSync(new URL(`../i18n/messages/parts/apps.${loc}.json`, import.meta.url), 'utf8')).apps.publish;
    for (const k of FINDING_KINDS) assert.equal(typeof p.security?.[k], 'string', `${loc} ${k}`);
    for (const k of ['linkLabel', 'visibility', 'visibilityListed', 'visibilityNotListed']) assert.equal(typeof p[k], 'string', `${loc} ${k}`);
    for (const k of ['heading', 'clean', 'hint']) assert.equal(typeof p.security[k], 'string', `${loc} security.${k}`);
  }
  assert.equal(findingKey('secret_in_code'), 'security.secret_in_code');
});

test('the app link appears only for a valid subdomain', () => {
  const valid = (s: string) => /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/.test(s);
  assert.equal(appLinkFor('my-shop', '.vibebuild.cc', valid), 'https://my-shop.vibebuild.cc');
  assert.equal(appLinkFor(' My-Shop ', 'vibebuild.cc', valid), 'https://my-shop.vibebuild.cc');
  assert.equal(appLinkFor('a', '.vibebuild.cc', valid), null);
  assert.equal(appLinkFor('', '.vibebuild.cc', valid), null);
});

test('explore part of the visibility line', () => {
  assert.equal(exploreKey(true), 'visibilityListed');
  assert.equal(exploreKey(false), 'visibilityNotListed');
});

test('loadSecurityCheck calls the endpoint and swallows errors', async () => {
  const paths: string[] = [];
  assert.deepEqual(await loadSecurityCheck(async (p) => { paths.push(p); return { checked: true, findings: [{ kind: 'secret_in_code', file: 'app.js' }] }; }, 'abc-123'), { findings: ['secret_in_code'] });
  assert.deepEqual(paths, ['/api/projects/abc-123/security-check']);
  assert.equal(await loadSecurityCheck(async () => { throw new Error('503'); }, 'abc-123'), null);
});
