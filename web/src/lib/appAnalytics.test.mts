import test from 'node:test';
import assert from 'node:assert/strict';
import { fillDays, parseAppAnalytics } from './appAnalytics.ts';

const OK = {
  success: true, days: 7, since: '2026-12-12',
  totals: { pageviews: 12, visitors: 5, returning: 2, signups: 1 },
  series: { visitors: [{ day: '2026-12-16', value: 3 }, { day: 'bad', value: 1 }], pageviews: [], returning: [], signups: [] },
  events: [{ name: 'signup_click', count: 4 }, { name: 'Bad Name', count: 1 }],
};

test('parses totals, series and clean event names', () => {
  const a = parseAppAnalytics(OK)!;
  assert.deepEqual(a.totals, { visitors: 5, pageviews: 12, returning: 2, signups: 1 });
  assert.deepEqual(a.series.visitors, [{ day: '2026-12-16', value: 3 }]);
  assert.deepEqual(a.events, [{ name: 'signup_click', count: 4 }]);
  assert.equal(a.since, '2026-12-12');
});

test('a missing or broken total means no answer, never zeros', () => {
  assert.equal(parseAppAnalytics(null), null);
  assert.equal(parseAppAnalytics({ totals: { pageviews: 1, visitors: 1, returning: 1 } }), null);
  assert.equal(parseAppAnalytics({ ...OK, totals: { ...OK.totals, visitors: -1 } }), null);
});

test('fillDays gives one value per day, zero for missing days', () => {
  const d = fillDays([{ day: '2026-12-16', value: 3 }, { day: '2026-12-14', value: 1 }], 3, new Date('2026-12-16T20:00:00Z'));
  assert.deepEqual(d, [{ day: '2026-12-14', value: 1 }, { day: '2026-12-15', value: 0 }, { day: '2026-12-16', value: 3 }]);
});

test('the exported-app block is read when complete, otherwise left out (the visitor numbers still show)', () => {
  const apk = { totals: { installs: 3, active: 4, opens: 9, downloads: 2 }, series: { installs: [] } };
  assert.deepEqual(parseAppAnalytics({ ...OK, apk })!.apk, { totals: { installs: 3, active: 4, opens: 9, downloads: 2 } });
  assert.equal(parseAppAnalytics(OK)!.apk, null);
  const broken = parseAppAnalytics({ ...OK, apk: { totals: { installs: 3, active: 4, opens: -1, downloads: 2 } } })!;
  assert.equal(broken.apk, null);
  assert.equal(broken.totals.visitors, 5);
});
