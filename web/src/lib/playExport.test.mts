import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { base64OfBytes, exportBody, KEY_ACCEPT, keyFileProblem, MAX_KEY_BYTES, packageProblem, playErrorKey } from './playExport.ts';
import { SUPPORTED_LOCALES } from '../i18n/locales.ts';

const DEF = 'com.vibebuild.app.a0f8e2b6c12344abc9def';
const en = JSON.parse(readFileSync(new URL('../i18n/messages/parts/playExport.en.json', import.meta.url), 'utf8'));
const has = (key: string) => key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en) !== undefined;

test('package rules: the same as the API (Java syntax, lowercase, 2+ parts, max 100; com.vibebuild only as our default; no com.example)', () => {
  for (const ok of ['com.acme.todo', 'io.github.jane_doe.app2', DEF, `com.${'a'.repeat(96)}`]) assert.equal(packageProblem(ok, DEF), null, ok);
  for (const bad of ['', 'todo', 'Com.acme.app', 'com..app', 'com.1app', 'com.acme-co.app', 'com.new.app', `com.${'a'.repeat(97)}`]) assert.equal(packageProblem(bad, DEF), 'package_format', bad);
  assert.equal(packageProblem('com.vibebuild.mine', DEF), 'package_reserved');
  assert.equal(packageProblem('com.example.app', DEF), 'package_example');
});

test('key file: a keystore extension, not empty, at most 64 KB', () => {
  for (const n of ['upload-key.jks', 'my.KEYSTORE', 'k.p12', 'k.pfx']) assert.equal(keyFileProblem(n, 4000), null, n);
  assert.equal(keyFileProblem('key.pem', 4000), 'key_type');
  assert.equal(keyFileProblem('key.jks', 0), 'key_size');
  assert.equal(keyFileProblem('key.jks', MAX_KEY_BYTES + 1), 'key_size');
  assert.ok(KEY_ACCEPT.startsWith('.jks,'));
});

test('request body: the package only while it can be chosen, the key only for an update, alias defaults to upload', () => {
  assert.deepEqual(exportBody({ packageName: ' com.acme.todo ', locked: false, key: null }), { packageName: 'com.acme.todo' });
  assert.deepEqual(exportBody({ packageName: 'com.acme.todo', locked: true, key: null }), {});
  assert.deepEqual(exportBody({ packageName: 'x', locked: true, key: { jks: 'QUJD', password: 'pw123456', alias: ' ' } }), { key: { jks: 'QUJD', password: 'pw123456', alias: 'upload' } });
});

test('every refusal code has an English message; unknown codes read as the general failure', () => {
  for (const code of ['package_format', 'package_reserved', 'package_example', 'package_locked', 'key_invalid', 'key_type', 'key_size', 'key_missing', 'password_missing', 'no_host', 'busy', 'rate_limited', 'build_failed', undefined, '__proto__']) {
    const key = playErrorKey(code);
    assert.ok(has(key), `${String(code)} -> ${key}`);
  }
  assert.equal(playErrorKey('whatever'), 'playExport.errors.failed');
});

test('English wording, pending the owner\'s approval: key facts are said', () => {
  const p = en.playExport;
  assert.equal(p.button, 'Download for Google Play');
  assert.match(p.firstHint, /does not keep a copy/);
  assert.match(p.keyHint, /not saved/);
  assert.match(p.intro, /Play App Signing on/);
  assert.match(p.packageHint, /can't change it/);
});

test('the request loader includes the playExport part, and every language has a file (English fills what is missing)', () => {
  assert.match(readFileSync(new URL('../i18n/request.ts', import.meta.url), 'utf8'), /'playExport'\] as const/);
  for (const l of SUPPORTED_LOCALES) JSON.parse(readFileSync(new URL(`../i18n/messages/parts/playExport.${l}.json`, import.meta.url), 'utf8'));
});

test('base64 of bytes', () => {
  assert.equal(base64OfBytes(new TextEncoder().encode('ABC').buffer as ArrayBuffer), 'QUJD');
  const big = new Uint8Array(70_000).fill(65);
  assert.equal(atob(base64OfBytes(big.buffer)).length, 70_000);
});

test('the project page shows the Google Play option only with the mode on and only to the owner', () => {
  const page = readFileSync(new URL('../app/(app)/project/[id]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /\{isOwner && modes\.aabExport && id && <div className="mt-3"><PlayExport /);
  const comp = readFileSync(new URL('../components/project/PlayExport.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(comp, /localStorage|sessionStorage|console\./);
});
