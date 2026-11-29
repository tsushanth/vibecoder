import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFunnel, buildSql, filterDimension, formatTable, parseSteps, toCsv, assertDimension, assertIdentifier, DEFAULT_STEPS, DIMENSIONS } from './funnelReport.mjs';
import { readViaPsql } from './funnel-by-dimension.mjs';

// A fixture shaped like the real view vb_growth_funnel_by_segment (backend/supabase/migrations/20261128000400_growth_views.sql):
// ONE ROW PER (dimension, segment); every person appears once in each dimension, so each dimension sums to the same 100 signups.
const row = (dimension, segment, signups, created_project, built_ready, built_ready_in_24h, second_project, second_day) =>
  ({ dimension, segment, signups, created_project, built_ready, built_ready_in_24h, second_project, second_day, built_ready_pct: 0, second_project_pct: 0 });
const VIEW = [
  row('country', 'US', 60, 40, 36, 30, 20, 10), row('country', 'RU', 25, 15, 12, 9, 5, 2), row('country', 'unknown', 15, 5, 4, 3, 1, 0),
  row('locale', 'en-US', 55, 38, 35, 29, 19, 9), row('locale', 'ru-RU', 25, 15, 12, 9, 5, 2), row('locale', 'unknown', 20, 7, 5, 4, 2, 1),
  row('locale_lang', 'en', 60, 40, 36, 30, 20, 10), row('locale_lang', 'ru', 25, 15, 12, 9, 5, 2), row('locale_lang', 'unknown', 15, 5, 4, 3, 1, 0),
  row('locale_region', 'US', 55, 38, 35, 29, 19, 9), row('locale_region', 'RU', 25, 15, 12, 9, 5, 2), row('locale_region', 'unknown', 20, 7, 5, 4, 2, 1),
  row('prompt_lang', 'en', 50, 40, 36, 30, 20, 10), row('prompt_lang', 'ru', 10, 10, 8, 6, 3, 1), row('prompt_lang', 'no_project', 40, 0, 0, 0, 0, 0),
  row('prompt_script', 'latin', 55, 45, 41, 33, 22, 10), row('prompt_script', 'cyrillic', 5, 5, 3, 3, 1, 1), row('prompt_script', 'no_project', 40, 0, 0, 0, 0, 0),
  row('platform', 'android', 70, 45, 40, 33, 20, 9), row('platform', 'web', 30, 10, 8, 6, 6, 3),
];
const opts = (groupCol = 'segment') => ({ groupCol, steps: DEFAULT_STEPS, minN: 30 });
const one = (dimension) => buildFunnel(filterDimension(VIEW, { dimension }), opts());

test('every dimension totals the real number of signups, not the sum over dimensions', () => {
  for (const d of DIMENSIONS) assert.equal(one(d).total.counts.signups, 100, d);
  // the old behaviour: no filter sums all seven dimensions
  assert.equal(buildFunnel(VIEW, opts()).total.counts.signups, 700);
});

test('a segment name shared by two dimensions is not doubled: "en" is the locale language OR the prompt language, never both', () => {
  assert.equal(one('locale_lang').groups.find((g) => g.group === 'en').counts.signups, 60);
  assert.equal(one('prompt_lang').groups.find((g) => g.group === 'en').counts.signups, 50);
  assert.equal(buildFunnel(VIEW, opts()).groups.find((g) => g.group === 'en').counts.signups, 110); // what the unfiltered script printed
});

test('country rows come out ordered with their funnel and flags', () => {
  const r = one('country');
  assert.deepEqual(r.groups.map((g) => g.group), ['US', 'RU', 'unknown']);
  assert.equal(r.groups[0].stepPct.built_ready, 90);
  assert.equal(r.groups[1].smallN, true);
  assert.equal(r.groups[0].smallN, false);
  assert.match(formatTable(r, { by: 'country' }), /\(all\)\s+100/);
});

test('the dimension must be one of the known ones; a view without a dimension column is refused', () => {
  assert.throws(() => assertDimension('prompt_language'), /must be one of/);
  assert.throws(() => assertDimension(undefined));
  assert.throws(() => filterDimension([{ segment: 'en', signups: 1 }], { dimension: 'country' }), /no "dimension" column/);
  assert.throws(() => filterDimension(VIEW, { dimension: 'country', dimensionCol: 'x; drop' }));
});

test('the SQL reads one dimension of one validated view, and nothing else can get into it', () => {
  assert.equal(buildSql('vb_growth_funnel_by_segment', 'country'), "select coalesce(json_agg(t), '[]'::json) from (select * from public.vb_growth_funnel_by_segment where dimension = 'country') t");
  assert.throws(() => buildSql('v; drop table users', 'country'));
  assert.throws(() => buildSql('v', "country' or '1'='1"));
});

test('psql is run without a shell and with no connection details on its command line', () => {
  let call;
  const rows = readViaPsql('select 1', (cmd, args, o) => { call = { cmd, args, o }; return '[{"dimension":"country","segment":"US","signups":3}]\n'; });
  assert.equal(call.cmd, 'psql');
  assert.deepEqual(call.args, ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', 'select 1']);
  assert.equal(rows[0].segment, 'US');
  assert.deepEqual(readViaPsql('select 1', () => ''), []);
});

test('the command line accepts no key, password or URL option, and prints none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'funnel-'));
  const file = join(dir, 'view.json');
  writeFileSync(file, JSON.stringify(VIEW));
  const script = new URL('./funnel-by-dimension.mjs', import.meta.url).pathname;
  const out = execFileSync('node', [script, '--dimension', 'locale_lang', '--input', file], { encoding: 'utf8', env: { PATH: process.env.PATH, PGPASSWORD: 'super-secret-value' } });
  assert.match(out, /^locale_lang/);
  assert.match(out, /\(all\)\s+100/);
  assert.equal(out.includes('super-secret-value'), false);
  for (const flag of ['--key', '--password', '--url', '--database-url']) {
    assert.throws(() => execFileSync('node', [script, '--dimension', 'country', flag, 'x', '--input', file], { stdio: 'pipe' }), /Command failed/);
  }
});

test('csv, steps and identifiers', () => {
  assert.equal(toCsv(one('platform')).split('\n').length, 4);
  assert.throws(() => parseSteps('signups'));
  assert.throws(() => assertIdentifier('a;b', 'x'));
  assert.deepEqual(buildFunnel([], opts()).groups, []);
});
