// The visible usage meter and the plain 429 messages. Both are behind one build-time flag, off by default: with it off the app behaves as
// before (the server's own sentence is shown, no meter). The backend has a matching switch (VIBEBUILD_USAGE_METER, docs/security-cost-guard.md).
// NEXT_PUBLIC_* values are inlined by `next build`, so flip it in the web build env and redeploy.
//
// Pure functions: the translator and the clock are passed in so they can be tested without React.
export const USAGE_METER_ON: boolean = process.env.NEXT_PUBLIC_USAGE_METER === '1';

type Values = Record<string, string | number>;
export type Translate = (key: string, values?: Values) => string;
type Hit = { status?: unknown; data?: unknown };

export const LIMIT_KEYS = [
  'limits.hit.dailyBuilds', 'limits.hit.dailyBuildsNoTime', 'limits.hit.projectTweaks',
  'limits.hit.dailyAction', 'limits.hit.dailyActionNoTime', 'limits.hit.hourly', 'limits.hit.hourlyNoTime',
  'limits.hit.network', 'limits.hit.networkNoTime', 'limits.hit.capacity', 'limits.hit.capacityNoTime',
] as const;
export const METER_KEYS = ['limits.meter.builds', 'limits.meter.buildsNone', 'limits.meter.resets', 'limits.meter.tweaks', 'limits.meter.tweaksNone'] as const;

/** "8:00 PM" when the time is later today in the reader's zone, "Nov 30, 4:00 PM" when it is another day; null for junk or a time already past. */
export function formatReset(iso: unknown, locale: string, now: Date = new Date(), timeZone?: string): string | null {
  if (typeof iso !== 'string') return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return null;
  const make = (loc: string) => {
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    const sameDay = day(at) === day(now);
    return new Intl.DateTimeFormat(loc, sameDay ? { timeZone, hour: 'numeric', minute: '2-digit' } : { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
  };
  try { return make(locale); } catch { return make('en'); }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Which message a 429 answer maps to, or null to keep the server's sentence. Only a 429 with a code the server is known to send. */
export function limitMessageKey(err: unknown, now: Date = new Date()): (typeof LIMIT_KEYS)[number] | null {
  if (!isObj(err)) return null;
  const hit = err as Hit;
  if (hit.status !== 429 || !isObj(hit.data)) return null;
  const d = hit.data;
  const timed = formatReset(d.resetsAt, 'en', now) !== null;
  const pick = (timedKey: (typeof LIMIT_KEYS)[number], bare: (typeof LIMIT_KEYS)[number]) => (timed ? timedKey : bare);
  switch (d.code) {
    case 'fair_use_limit':
      if (d.scope === 'daily_generations' && count(d.limit) !== null) return pick('limits.hit.dailyBuilds', 'limits.hit.dailyBuildsNoTime');
      if (d.scope === 'tweaks_per_project' && count(d.limit) !== null) return 'limits.hit.projectTweaks';
      return null;
    case 'user_daily': return pick('limits.hit.dailyAction', 'limits.hit.dailyActionNoTime');
    case 'user_hourly': return pick('limits.hit.hourly', 'limits.hit.hourlyNoTime');
    case 'ip_limit': return pick('limits.hit.network', 'limits.hit.networkNoTime');
    case 'daily_capacity': return pick('limits.hit.capacity', 'limits.hit.capacityNoTime');
    default: return null;
  }
}

/** The friendly text for a failed request (an ApiError or the stream's HTTP error: anything with `status` and `data`), or null. */
export function limitMessageFromError(err: unknown, t: Translate, locale: string, now: Date = new Date(), enabled: boolean = USAGE_METER_ON): string | null {
  if (!enabled) return null;
  const key = limitMessageKey(err, now);
  if (!key) return null;
  const d = (err as { data: Record<string, unknown> }).data;
  const values: Values = {};
  const limit = count(d.limit);
  if (limit !== null && (key === 'limits.hit.dailyBuilds' || key === 'limits.hit.dailyBuildsNoTime' || key === 'limits.hit.projectTweaks')) values.limit = limit;
  if (!key.endsWith('NoTime') && key !== 'limits.hit.projectTweaks') values.time = formatReset(d.resetsAt, locale, now) ?? '';
  return t(key, values);
}

export interface UsageNumbers {
  builds: { used: number | null; limit: number; left: number | null; resetsAt: string | null };
  tweaks: { used: number | null; limit: number; left: number | null } | null;
}

/** The GET /api/usage answer, or null when it is not the shape this app understands (the meter then stays hidden). */
export function parseUsage(raw: unknown): UsageNumbers | null {
  if (!isObj(raw) || !isObj(raw.builds)) return null;
  const limit = count(raw.builds.limit);
  if (limit === null) return null;
  const builds = { used: count(raw.builds.used), limit, left: count(raw.builds.left), resetsAt: typeof raw.builds.resetsAt === 'string' ? raw.builds.resetsAt : null };
  let tweaks: UsageNumbers['tweaks'] = null;
  if (isObj(raw.tweaks)) {
    const tl = count(raw.tweaks.limit);
    if (tl !== null) tweaks = { used: count(raw.tweaks.used), limit: tl, left: count(raw.tweaks.left) };
  }
  return { builds, tweaks };
}

/** The meter's lines (any may be null = show nothing for it). A count the server could not read is hidden, never shown as zero. */
export function meterLines(u: UsageNumbers, t: Translate, locale: string, now: Date = new Date(), timeZone?: string): { builds: string | null; reset: string | null; tweaks: string | null } {
  let builds: string | null = null; let reset: string | null = null; let tweaks: string | null = null;
  const time = formatReset(u.builds.resetsAt, locale, now, timeZone);
  if (u.builds.left !== null) {
    if (u.builds.left === 0 && time) builds = t('limits.meter.buildsNone', { time });
    else {
      builds = t('limits.meter.builds', { left: u.builds.left, limit: u.builds.limit });
      if (time && u.builds.left > 0) reset = t('limits.meter.resets', { time });
    }
  }
  if (u.tweaks && u.tweaks.left !== null) {
    tweaks = u.tweaks.left === 0 ? t('limits.meter.tweaksNone', { limit: u.tweaks.limit }) : t('limits.meter.tweaks', { left: u.tweaks.left, limit: u.tweaks.limit });
  }
  return { builds, reset, tweaks };
}
