import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFunnel, formatTable, parseSteps, toCsv, viewUrl, assertIdentifier } from './funnelReport.mjs';

const rows = [
  { lang: 'en', signups: 100, first_project: 60, first_build: 55 },
  { lang: 'ru', signups: '20', first_project: '10', first_build: '8' },
  { lang: 'ru', signups: 5, first_project: 5, first_build: 4 }, // same group again (another day): summed
  { lang: null, signups: 3, first_project: 0, first_build: 0 },
];
const opts = { groupCol: 'lang', steps: ['signups', 'first_project', 'first_build'], minN: 30 };

test('groups are summed, ordered by the entry step, and unknown is kept visible', () => {
  const r = buildFunnel(rows, opts);
  assert.deepEqual(r.groups.map((g) => g.group), ['en', 'ru', '(unknown)']);
  assert.deepEqual(r.groups[1].counts, { signups: 25, first_project: 15, first_build: 12 });
  assert.deepEqual(r.total.counts, { signups: 128, first_project: 75, first_build: 67 });
});

test('step conversion is from the previous step and from the entry step; zero entry gives no percentage', () => {
  const r = buildFunnel(rows, opts);
  assert.equal(r.groups[0].stepPct.first_project, 60);
  assert.equal(r.groups[0].stepPct.first_build, 91.7);
  assert.equal(r.groups[0].fromFirstPct.first_build, 55);
  assert.equal(r.groups[2].stepPct.first_build, null);
  assert.equal(buildFunnel([{ lang: 'x', signups: 0, first_project: 0, first_build: 0 }], opts).groups[0].fromFirstPct.first_build, null);
});

test('small groups are flagged not conclusive', () => {
  const r = buildFunnel(rows, opts);
  assert.deepEqual(r.groups.map((g) => g.smallN), [false, true, true]);
  assert.match(formatTable(r, { by: 'language' }), /n<30: not conclusive/);
});

test('table and csv render every group and a total', () => {
  const r = buildFunnel(rows, opts);
  const t = formatTable(r, { by: 'language' });
  assert.match(t, /^language/);
  assert.match(t, /\(all\)/);
  const csv = toCsv(r).split('\n');
  assert.equal(csv.length, 5);
  assert.match(csv[0], /^group,signups,first_project,first_build,first_project_pct_prev/);
});

test('steps and names are validated; the view address carries no key', () => {
  assert.throws(() => parseSteps('signups'));
  assert.throws(() => parseSteps('a,b;drop'));
  assert.throws(() => assertIdentifier('v?select=*&x', '--view'));
  assert.equal(viewUrl('https://x.supabase.co/', 'my_view'), 'https://x.supabase.co/rest/v1/my_view?select=*&limit=10000');
  assert.throws(() => viewUrl('http://evil.example', 'v'));
  assert.throws(() => viewUrl('https://x.co', '../admin'));
});

test('an empty view gives an empty report, not a crash', () => {
  const r = buildFunnel([], opts);
  assert.equal(r.groups.length, 0);
  assert.equal(r.total.counts.signups, 0);
  formatTable(r, { by: 'language' });
});
