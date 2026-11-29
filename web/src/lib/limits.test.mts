import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatReset, limitMessageFromError, limitMessageKey, meterLines, parseUsage, LIMIT_KEYS, METER_KEYS } from './limits.ts';

// Plain 429 messages ("what limit, when it resets") and the usage meter text. Pure: the translator is passed in.

const NOW = new Date('2026-11-29T15:30:00Z');
const t = (key: string, values?: Record<string, string | number>) => `${key}${values ? `|${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(',')}` : ''}`;
const hit = (data: Record<string, unknown>, status = 429) => ({ status, data });

test('limitMessageKey: each limit the server reports maps to its own message, with or without a reset time', () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ code: 'fair_use_limit', scope: 'daily_generations', limit: 30, resetsAt: '2026-11-30T00:00:00Z' }, 'limits.hit.dailyBuilds'],
    [{ code: 'fair_use_limit', scope: 'daily_generations', limit: 30 }, 'limits.hit.dailyBuildsNoTime'],
    [{ code: 'fair_use_limit', scope: 'tweaks_per_project', limit: 50 }, 'limits.hit.projectTweaks'],
    [{ code: 'user_daily', resetsAt: '2026-11-30T00:00:00Z' }, 'limits.hit.dailyAction'],
    [{ code: 'user_daily' }, 'limits.hit.dailyActionNoTime'],
    [{ code: 'user_hourly', resetsAt: '2026-11-29T16:10:00Z' }, 'limits.hit.hourly'],
    [{ code: 'user_hourly' }, 'limits.hit.hourlyNoTime'],
    [{ code: 'ip_limit', resetsAt: '2026-11-29T16:10:00Z' }, 'limits.hit.network'],
    [{ code: 'ip_limit' }, 'limits.hit.networkNoTime'],
    [{ code: 'daily_capacity', resetsAt: '2026-11-30T00:00:00Z' }, 'limits.hit.capacity'],
    [{ code: 'daily_capacity' }, 'limits.hit.capacityNoTime'],
  ];
  for (const [data, key] of cases) assert.equal(limitMessageKey(hit(data), NOW), key, JSON.stringify(data));
});

test('limitMessageKey: only a 429 with a known code; everything else keeps the server text', () => {
  assert.equal(limitMessageKey(hit({ code: 'user_hourly' }, 503), NOW), null);
  assert.equal(limitMessageKey(hit({ code: 'budget_unavailable' }), NOW), null);
  assert.equal(limitMessageKey(hit({ code: 'fair_use_limit', scope: 'something_new' }), NOW), null);
  assert.equal(limitMessageKey(hit({}), NOW), null);
  assert.equal(limitMessageKey({ status: 429 }, NOW), null);
  assert.equal(limitMessageKey(null, NOW), null);
  assert.equal(limitMessageKey('429', NOW), null);
  assert.equal(limitMessageKey(hit({ code: 'constructor' }), NOW), null);
});

test('limitMessageKey: a reset time that is not a time, or is already past, counts as no time', () => {
  assert.equal(limitMessageKey(hit({ code: 'user_hourly', resetsAt: 'soon' }), NOW), 'limits.hit.hourlyNoTime');
  assert.equal(limitMessageKey(hit({ code: 'user_hourly', resetsAt: '2026-11-29T15:00:00Z' }), NOW), 'limits.hit.hourlyNoTime');
  assert.equal(limitMessageKey(hit({ code: 'user_hourly', resetsAt: 12345 }), NOW), 'limits.hit.hourlyNoTime');
});

test('limitMessageFromError: off unless the flag is on (the server text is shown as before)', () => {
  const err = Object.assign(new Error('You are doing that too often.'), hit({ code: 'user_hourly', resetsAt: '2026-11-29T16:10:00Z' }));
  assert.equal(limitMessageFromError(err, t, 'en', NOW, false), null);
  assert.match(limitMessageFromError(err, t, 'en', NOW, true) ?? '', /^limits\.hit\.hourly\|time=/);
});

test('limitMessageFromError: passes the numbers the message needs, and the limit as a plain number', () => {
  const err = Object.assign(new Error('x'), hit({ code: 'fair_use_limit', scope: 'tweaks_per_project', limit: 50, used: 50 }));
  assert.equal(limitMessageFromError(err, t, 'en', NOW, true), 'limits.hit.projectTweaks|limit=50');
  const daily = Object.assign(new Error('x'), hit({ code: 'fair_use_limit', scope: 'daily_generations', limit: 30, resetsAt: '2026-11-30T00:00:00Z' }));
  assert.match(limitMessageFromError(daily, t, 'en', NOW, true) ?? '', /^limits\.hit\.dailyBuilds\|limit=30,time=.+/);
  const noLimit = Object.assign(new Error('x'), hit({ code: 'fair_use_limit', scope: 'daily_generations', limit: 'many' }));
  assert.equal(limitMessageFromError(noLimit, t, 'en', NOW, true), null, 'a message that needs a number is not shown without one');
  assert.equal(limitMessageFromError(new Error('boom'), t, 'en', NOW, true), null);
  assert.equal(limitMessageFromError(undefined, t, 'en', NOW, true), null);
});

test('formatReset: a time of day when it is today (in the reader\'s zone), a date and time otherwise; null for junk or the past', () => {
  const same = formatReset('2026-11-29T20:00:00Z', 'en', NOW, 'UTC');
  assert.match(same ?? '', /8:00\s?PM/);
  assert.doesNotMatch(same ?? '', /Nov/);
  const later = formatReset('2026-11-30T00:00:00Z', 'en', NOW, 'UTC');
  assert.match(later ?? '', /Nov/); assert.match(later ?? '', /30/);
  assert.equal(formatReset('nope', 'en', NOW, 'UTC'), null);
  assert.equal(formatReset('2026-11-29T15:30:00Z', 'en', NOW, 'UTC'), null);
  assert.equal(formatReset(undefined as unknown as string, 'en', NOW, 'UTC'), null);
  assert.ok(formatReset('2026-11-30T00:00:00Z', 'zh-TW', NOW, 'UTC'));
  assert.ok(formatReset('2026-11-30T00:00:00Z', 'not a locale!!', NOW, 'UTC'), 'a bad locale falls back instead of throwing');
});

test('parseUsage: accepts the server shape, drops anything malformed', () => {
  const ok = parseUsage({ ok: true, now: 'x', builds: { used: 4, limit: 30, left: 26, resetsAt: '2026-11-30T00:00:00Z' }, tweaks: { used: 7, limit: 50, left: 43 } });
  assert.deepEqual(ok, { builds: { used: 4, limit: 30, left: 26, resetsAt: '2026-11-30T00:00:00Z' }, tweaks: { used: 7, limit: 50, left: 43 } });
  assert.deepEqual(parseUsage({ builds: { used: null, limit: 30, left: null, resetsAt: 'x' } }), { builds: { used: null, limit: 30, left: null, resetsAt: 'x' }, tweaks: null });
  for (const bad of [null, undefined, 5, 'x', {}, { builds: {} }, { builds: { limit: 'a', left: 1 } }, { builds: { limit: -1, left: 1 } }]) assert.equal(parseUsage(bad), null, JSON.stringify(bad));
  assert.equal(parseUsage({ builds: { used: 1, limit: 30, left: 29, resetsAt: 'x' }, tweaks: { limit: 'a' } })?.tweaks, null);
});

test('meterLines: builds left with the reset time, a clear message at zero, nothing when the count is unknown', () => {
  const u = (left: number | null) => parseUsage({ builds: { used: left === null ? null : 30 - left, limit: 30, left, resetsAt: '2026-11-30T00:00:00Z' } })!;
  const some = meterLines(u(26), t, 'en', NOW, 'UTC');
  assert.equal(some.builds, 'limits.meter.builds|left=26,limit=30'); assert.match(some.reset ?? '', /^limits\.meter\.resets\|time=/);
  const none = meterLines(u(0), t, 'en', NOW, 'UTC');
  assert.match(none.builds ?? '', /^limits\.meter\.buildsNone\|time=/); assert.equal(none.reset, null);
  const unknown = meterLines(u(null), t, 'en', NOW, 'UTC');
  assert.deepEqual(unknown, { builds: null, reset: null, tweaks: null });
});

test('meterLines: tweaks left on the project, a clear message at zero', () => {
  const base = { builds: { used: 1, limit: 30, left: 29, resetsAt: '2026-11-30T00:00:00Z' } };
  assert.equal(meterLines(parseUsage({ ...base, tweaks: { used: 7, limit: 50, left: 43 } })!, t, 'en', NOW, 'UTC').tweaks, 'limits.meter.tweaks|left=43,limit=50');
  assert.equal(meterLines(parseUsage({ ...base, tweaks: { used: 50, limit: 50, left: 0 } })!, t, 'en', NOW, 'UTC').tweaks, 'limits.meter.tweaksNone|limit=50');
  assert.equal(meterLines(parseUsage({ ...base, tweaks: { used: null, limit: 50, left: null } })!, t, 'en', NOW, 'UTC').tweaks, null);
  assert.equal(meterLines(parseUsage(base)!, t, 'en', NOW, 'UTC').tweaks, null);
});

// ---- the strings --------------------------------------------------------------------------------------------------------------------

const dir = new URL('../i18n/messages/parts/', import.meta.url);
const load = (l: string): Record<string, unknown> => JSON.parse(readFileSync(new URL(`limits.${l}.json`, dir), 'utf8'));
function flat(o: Record<string, unknown>, p = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object') Object.assign(out, flat(v as Record<string, unknown>, `${p}${k}.`));
    else out[`${p}${k}`] = String(v);
  }
  return out;
}
const LOCALES = ['de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt', 'zh', 'zh-TW', 'zh-HK'];
const en = flat(load('en'));
const vars = (s: string) => [...s.matchAll(/\{[^}]+\}/g)].map((m) => m[0]).sort();

test('every key the code can ask for exists in English, and every English key is used', () => {
  const asked = [...LIMIT_KEYS, ...METER_KEYS];
  for (const k of asked) assert.ok(en[k], k);
  assert.deepEqual(Object.keys(en).sort(), [...asked].sort());
  for (const [k, v] of Object.entries(en)) assert.ok(v.trim().length > 0, k);
});

test('English copy is plain: no apostrophes (they are special in message syntax), no em dashes', () => {
  for (const [k, v] of Object.entries(en)) { assert.doesNotMatch(v, /['’—]/, k); }
});

test('English messages with a time name it, and the ones without never ask for it', () => {
  for (const [k, v] of Object.entries(en)) {
    if (/NoTime$/.test(k)) assert.ok(!v.includes('{time}'), k);
    else if (k.startsWith('limits.hit.') && !k.endsWith('projectTweaks')) assert.ok(v.includes('{time}'), k);
  }
  assert.ok(en['limits.hit.projectTweaks'].includes('{limit}'));
});

for (const l of LOCALES) {
  test(`${l}: has every limits key, none extra, and the same placeholders as English`, () => {
    const loc = flat(load(l));
    assert.deepEqual(Object.keys(loc).sort(), Object.keys(en).sort());
    for (const k of Object.keys(en)) assert.deepEqual(vars(loc[k]), vars(en[k]), `${l} ${k}`);
  });
}

test('the messages are loaded as a part of the message bundle', () => {
  const src = readFileSync(new URL('../i18n/request.ts', import.meta.url), 'utf8');
  assert.match(src, /'limits'/);
});

test('the flag defaults off and is a build-time switch', () => {
  const src = readFileSync(new URL('./limits.ts', import.meta.url), 'utf8');
  assert.match(src, /NEXT_PUBLIC_USAGE_METER === '1'/);
});
