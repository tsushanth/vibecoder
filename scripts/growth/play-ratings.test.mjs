import test from 'node:test';
import assert from 'node:assert/strict';
import { countReviews, parseCsv } from './play-ratings.mjs';

test('reads quoted reports and counts one and two star reviews per period, an edited review once', () => {
  const head = 'Package Name,Review Submit Date and Time,Review Submit Millis Since Epoch,Review Last Update Date and Time,Star Rating,Review Text,Review Link,Device';
  const row = (date, stars, link, updated = date, text = '"a, ""b""\nc"') => `p,${date},1,${updated},${stars},${text},${link},d`;
  const rows = parseCsv(`﻿${head}\n${row('2026-11-12T00:00:00Z', 1, 'a')}\n${row('2026-11-13T00:00:00Z', 5, 'b')}\n${row('2026-12-05T00:00:00Z', 2, 'c')}\n${row('2026-11-12T00:00:00Z', 4, 'a', '2026-12-06T00:00:00Z')}\n`);
  assert.equal(rows.length, 4); assert.equal(rows[0]['Review Text'], 'a, "b"\nc');
  const out = countReviews(rows, { from: Date.parse('2026-11-10'), cutover: Date.parse('2026-12-04'), to: Date.parse('2026-12-10') });
  assert.deepEqual([out.before.reviews, out.before.one_or_two_stars], [2, 0]);
  assert.deepEqual([out.after.reviews, out.after.one_or_two_stars, out.after.one_or_two_stars_pct], [1, 1, 100]);
  assert.equal(out.newest_review, '2026-12-05');
});
