import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOverview, parsePage, cellText, exportFileName, dataPath, dataErrorKey, createDataClient, DATA_ERROR_KEYS, DATA_VIEW } from './dataView.ts';

const PID = '11111111-2222-3333-4444-555555555555';
const ROW = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

test('the switch is off unless the build turns it on', () => { assert.equal(DATA_VIEW, false); });

test('the overview keeps only well-formed tables and never trusts a name or an access level', () => {
  const o = parseOverview({ target: 'published', available: ['published', 'x', 'preview'], tables: [
    { name: 'posts', access: 'public_read', rows: 3, viewable: true, columns: [{ name: 'id', type: 'uuid' }, { name: '<img onerror=1>', type: 'text' }] },
    { name: 'Bad Name', access: 'owner', rows: 1 }, { name: 'ok', access: 'root', rows: 1 }, 'x', null,
    { name: 'orders', access: 'inbox', rows: -4, viewable: true, people: true, columns: [] },
  ] });
  assert.deepEqual(o?.available, ['published', 'preview']);
  assert.deepEqual(o?.tables.map((t) => [t.name, t.access, t.rows, t.viewable, t.people]), [['posts', 'public_read', 3, true, false], ['orders', 'inbox', 0, true, true]]);
  assert.deepEqual(o?.tables[0].columns, [{ name: 'id', type: 'uuid' }]);
  assert.equal(parseOverview({}), null); assert.equal(parseOverview(null), null);
});

test('a page needs columns and rows; non-object rows are dropped', () => {
  assert.equal(parsePage({ rows: [] }), null);
  const p = parsePage({ page: 2, columns: [{ name: 'note', type: 'text' }], rows: [{ note: 'a' }, 'x', null, [1]], hasMore: true });
  assert.deepEqual([p?.page, p?.rows.length, p?.hasMore], [2, 1, true]);
});

test('every cell becomes a plain string: markup stays characters, long text is cut, objects are written out', () => {
  assert.equal(cellText('<script>alert(1)</script>'), '<script>alert(1)</script>');
  assert.equal(cellText(null), ''); assert.equal(cellText(5), '5'); assert.equal(cellText(true), 'true'); assert.equal(cellText({ a: [1] }), '{"a":[1]}');
  assert.equal(cellText('x'.repeat(5000)).length, 2001);
});

test('download names and paths cannot be bent', () => {
  assert.equal(exportFileName('posts', 'csv', new Date('2026-12-07T10:00:00Z')), 'posts-20261207.csv');
  assert.equal(exportFileName('../x"', 'json', new Date('2026-12-07T10:00:00Z')), 'data-20261207.json');
  assert.equal(dataPath(PID, 'posts', 'rows', ROW), `/api/projects/${PID}/data/posts/rows/${ROW}`);
  for (const bad of [['..'], ['a/b'], ['a?b'], ['']]) assert.throws(() => dataPath(PID, ...bad));
  assert.throws(() => dataPath('../x'));
});

test('status codes map to translation keys, and every key the code can return is listed', () => {
  assert.deepEqual([401, 403, 404, 413, 429, 502, 503, 500].map(dataErrorKey), ['data.error.signIn', 'data.error.forbidden', 'data.error.notFound', 'data.error.tooLarge', 'data.error.rateLimited', 'data.error.unavailable', 'data.error.unavailable', 'data.error.unknown']);
  for (const k of [401, 403, 404, 413, 429, 502, 500, 0].map((s) => (s ? dataErrorKey(s) : 'data.error.network'))) assert.ok((DATA_ERROR_KEYS as readonly string[]).includes(k));
});

test('the client sends the token and nothing else, never a user id, and reports failures as keys', async () => {
  const seen: { url: string; method?: string; headers: Record<string, string> }[] = [];
  const mk = (res: Response | Error) => createDataClient({ baseUrl: 'https://api.test', withAuth: async (h) => ({ ...h, Authorization: 'Bearer tok' }), fetchImpl: (async (u: string, i: RequestInit) => { seen.push({ url: u, method: i.method, headers: i.headers as Record<string, string> }); if (res instanceof Error) throw res; return res; }) as typeof fetch });
  const ok = await mk(new Response(JSON.stringify({ target: 'published', available: ['published'], tables: [] }), { status: 200 })).overview(PID);
  assert.equal(ok.ok, true); assert.equal(seen[0].url, `https://api.test/api/projects/${PID}/data`); assert.equal(seen[0].headers.Authorization, 'Bearer tok'); assert.ok(!seen[0].url.includes('userId'));
  const pg = await mk(new Response('{}', { status: 404 })).page(PID, 'posts', 2, 'preview');
  assert.deepEqual([pg.ok, !pg.ok && pg.errorKey], [false, 'data.error.notFound']); assert.equal(seen[1].url, `https://api.test/api/projects/${PID}/data/posts?page=2&app=preview`);
  const ex = await mk(new Response('a,b', { status: 200, headers: { 'x-export-rows': '2', 'x-export-truncated': '1' } })).export(PID, 'posts', 'csv');
  assert.deepEqual([ex.ok, ex.ok && ex.rows, ex.ok && ex.truncated], [true, 2, true]);
  const del = await mk(new Response('{}', { status: 200 })).deleteRow(PID, 'posts', ROW); assert.equal(del.ok, true); assert.equal(seen.at(-1)?.method, 'DELETE');
  assert.equal((await mk(new Response('{}', { status: 200 })).deleteRow(PID, 'posts', 'not-a-uuid')).ok, false);
  const net = await mk(new Error('down')).overview(PID); assert.deepEqual([net.ok, !net.ok && net.errorKey], [false, 'data.error.network']);
});

test('the panel draws every cell as text and has no way to put markup on the page', () => {
  const src = readFileSync(new URL('../components/project/DataPanel.tsx', import.meta.url), 'utf8');
  for (const bad of ['dangerouslySetInnerHTML', 'innerHTML', '<a href={cell', 'href={cellText', '<img', 'srcDoc']) assert.ok(!src.includes(bad), bad);
  assert.ok(src.includes('cellText('));
});

test('a submit table (what visitors send without signing in) is listed, and its contact column arrives marked as not verified', () => {
  const o = parseOverview({ target: 'published', tables: [{ name: 'orders', access: 'submit', rows: 2, viewable: true, people: false, columns: [{ name: 'name', type: 'text' }, { name: 'contact', type: 'unverified' }] }] });
  assert.deepEqual(o?.tables.map((t) => [t.name, t.access, t.rows, t.viewable, t.people]), [['orders', 'submit', 2, true, false]]);
  assert.deepEqual(parsePage({ columns: [{ name: 'contact', type: 'unverified' }], rows: [{ contact: '+34 612 345 678' }] })?.columns, [{ name: 'contact', type: 'unverified' }]);
  const src = readFileSync(new URL('../components/project/DataPanel.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes("c.type === 'unverified'") && src.includes("t('data.notVerified')"), 'the panel labels the column');
  for (const lang of ['de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh-HK', 'zh-TW', 'zh']) {
    const m = JSON.parse(readFileSync(new URL(`../i18n/messages/parts/data.${lang}.json`, import.meta.url), 'utf8'));
    const d = m.data || m;
    assert.ok(typeof d.notVerified === 'string' && d.notVerified && typeof d.access?.submit === 'string' && d.access.submit, lang);
  }
});

test('every access level the platform has is shown, with a label in every language (guest and maker_write tables were dropped)', async () => {
  const { ACCESS_KEYS } = await import('./dataView.ts');
  const platform = readFileSync(new URL('../../../platform/data/schema.js', import.meta.url), 'utf8');
  const levels = JSON.parse(/export const ACCESS = (\[[^\]]*\])/.exec(platform)![1].replace(/'/g, '"'));
  assert.deepEqual([...ACCESS_KEYS].sort(), [...levels].sort());
  const o = parseOverview({ target: 'published', tables: [{ name: 'votes', access: 'guest', rows: 3, viewable: true }, { name: 'menu', access: 'maker_write', rows: 5, viewable: true }] });
  assert.deepEqual(o?.tables.map((t) => [t.name, t.access]), [['votes', 'guest'], ['menu', 'maker_write']]);
  for (const lang of ['de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh-HK', 'zh-TW', 'zh']) {
    const d = JSON.parse(readFileSync(new URL(`../i18n/messages/parts/data.${lang}.json`, import.meta.url), 'utf8')).data;
    for (const k of levels) assert.ok(typeof d.access[k] === 'string' && d.access[k], `${lang} ${k}`);
  }
});
