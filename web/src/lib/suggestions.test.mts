import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ideasFromIds,
  linkToken,
  openedFromLink,
  readAccountSetting,
  readProjectSetting,
  saveAccountSetting,
  saveProjectSetting,
  withoutLinkParams,
  type SuggestionApi,
} from './suggestions.ts';
import { NEXT_STEP_IDS } from './nextSteps.ts';

const P = '00000000-0000-4000-8000-000000000001';
function fake(handlers: Record<string, (body?: Record<string, unknown>) => unknown>) {
  const calls: string[] = [];
  const run = (m: string) => async (path: string, body?: Record<string, unknown>) => {
    calls.push(`${m} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
    const h = handlers[`${m} ${path}`];
    if (!h) throw new Error('no route');
    const r = h(body);
    if (r instanceof Error) throw r;
    return r as never;
  };
  const api: SuggestionApi = { get: run('GET'), put: run('PUT'), post: run('POST') };
  return { api, calls };
}

test('account switch: read as on or off, and unavailable until the server has it', async () => {
  assert.deepEqual(await readAccountSetting(fake({ 'GET /api/suggestions/settings': () => ({ enabled: false, available: true }) }).api), { enabled: false, available: true });
  assert.deepEqual(await readAccountSetting(fake({ 'GET /api/suggestions/settings': () => ({ enabled: true, available: false }) }).api), { enabled: true, available: false });
  assert.deepEqual(await readAccountSetting(fake({ 'GET /api/suggestions/settings': () => ({}) }).api), { enabled: true, available: false }, 'a bare answer shows nothing');
  assert.equal(await readAccountSetting(fake({}).api), null, 'an error leaves the row out');
});

test('account switch: save returns the saved value, or null (kept as is, error shown) when it did not save', async () => {
  const f = fake({ 'PUT /api/suggestions/settings': (b) => ({ success: true, enabled: b?.enabled }) });
  assert.equal(await saveAccountSetting(f.api, false), false);
  assert.equal(await saveAccountSetting(f.api, true), true);
  assert.deepEqual(f.calls, ['PUT /api/suggestions/settings {"enabled":false}', 'PUT /api/suggestions/settings {"enabled":true}']);
  assert.equal(await saveAccountSetting(fake({ 'PUT /api/suggestions/settings': () => new Error('503') }).api, false), null);
  assert.equal(await saveAccountSetting(fake({ 'PUT /api/suggestions/settings': () => ({ error: 'x' }) }).api, false), null);
});

test('app switch: reads both levels, saves for one app, refuses a bad id before any call', async () => {
  const f = fake({
    [`GET /api/suggestions/projects/${P}`]: () => ({ enabled: false, accountEnabled: true, available: true }),
    [`PUT /api/suggestions/projects/${P}`]: (b) => ({ success: true, enabled: b?.enabled }),
  });
  assert.deepEqual(await readProjectSetting(f.api, P), { enabled: false, accountEnabled: true, available: true });
  assert.equal(await saveProjectSetting(f.api, P, true), true);
  assert.equal(await readProjectSetting(f.api, '../etc'), null);
  assert.equal(await saveProjectSetting(f.api, 'nope', true), null);
  assert.equal(f.calls.length, 2);
  assert.equal(await readProjectSetting(fake({}).api, P), null);
});

test('ideas from a link: only the closed list, at most three, no repeats, never a raw id as the words', () => {
  assert.deepEqual(ideasFromIds(['dark_mode', 'chart', 'dark_mode', 'sound', 'share']).map((s) => s.id), ['dark_mode', 'chart', 'sound']);
  assert.deepEqual(ideasFromIds(['<script>', 'nope', 7, null, '']), []);
  assert.deepEqual(ideasFromIds('dark_mode'), []);
  const [one] = ideasFromIds(['export_csv']);
  assert.equal(one.label, 'Export csv'); assert.equal(one.prompt, 'Export csv');
  for (const id of NEXT_STEP_IDS) assert.equal(ideasFromIds([id]).length, 1, id);
});

test('link token: taken from ns when it looks like a token, else null', () => {
  const t = 'eyJ2IjoxfQ.abcdefghijklmnopqrstuvwxyz_-0123456789';
  assert.equal(linkToken(`?chips=1&ns=${t}`), t);
  assert.equal(linkToken(new URLSearchParams({ ns: t })), t);
  for (const bad of ['', '?chips=1', '?ns=short', '?ns=has space here that is long enough', `?ns=${'a'.repeat(2000)}`, '?ns=<script>alert(1)</script>']) assert.equal(linkToken(bad), null, bad);
});

test('opening from a link: posts the token and returns the ideas; any failure gives none and never throws', async () => {
  const t = 'tok'.repeat(10);
  const f = fake({ 'POST /api/suggestions/opened': () => ({ success: true, recorded: true, ideas: ['dark_mode', 'bogus', 'chart'] }) });
  assert.deepEqual((await openedFromLink(f.api, t)).map((s) => s.id), ['dark_mode', 'chart']);
  assert.deepEqual(f.calls, [`POST /api/suggestions/opened {"t":"${t}"}`]);
  assert.deepEqual(await openedFromLink(fake({ 'POST /api/suggestions/opened': () => new Error('400') }).api, t), []);
  assert.deepEqual(await openedFromLink(fake({ 'POST /api/suggestions/opened': () => ({ success: true }) }).api, t), [], 'switch off: no ideas');
});

test('the address loses the link parameters and keeps everything else', () => {
  assert.equal(withoutLinkParams('https://vibebuild.cc/project/abc?utm_source=nextstep&utm_medium=email&chips=1&ns=tok&keep=1#x'), '/project/abc?keep=1#x');
  assert.equal(withoutLinkParams('https://vibebuild.cc/project/abc'), '/project/abc');
});

test('every language has the new words, with the same placeholders as English', () => {
  const dir = new URL('../i18n/messages/parts/', import.meta.url);
  const load = (part: string, l: string) => JSON.parse(readFileSync(new URL(`${part}.${l}.json`, dir), 'utf8'));
  type Msgs = { apps: { suggestions: Record<string, string> }; account: { page: Record<string, string> } };
  const keys: [string, (d: Msgs) => Record<string, string>][] = [
    ['apps', (d) => d.apps.suggestions],
    ['account', (d) => Object.fromEntries(Object.entries(d.account.page).filter(([k]) => /^suggestion/.test(k)))],
  ];
  const langs = ['de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-HK', 'zh-TW'];
  for (const [part, pick] of keys) {
    const en = pick(load(part, 'en'));
    assert.ok(Object.keys(en).length >= 3, part);
    for (const l of langs) {
      const got = pick(load(part, l));
      assert.deepEqual(Object.keys(got).sort(), Object.keys(en).sort(), `${part} ${l}`);
      for (const k of Object.keys(en)) { assert.ok(got[k] && got[k].trim(), `${part} ${l} ${k}`); assert.notEqual(got[k], en[k], `${part} ${l} ${k} is still English`); }
    }
  }
});
