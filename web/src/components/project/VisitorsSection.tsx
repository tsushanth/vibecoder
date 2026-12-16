'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api, ApiError } from '@/lib/api';
import { APK_METRICS, fillDays, parseAppAnalytics, type AppAnalytics, type Metric } from '@/lib/appAnalytics';

type Load = { state: 'loading' } | { state: 'ready'; data: AppAnalytics } | { state: 'hidden' } | { state: 'error' };

const SHOWN: Metric[] = ['visitors', 'pageviews', 'returning', 'signups'];

// Visitor numbers of the creator's published app, at the top of the Data panel: counts and event names only.
export function VisitorsSection({ projectId, reloadKey }: { projectId: string; reloadKey?: string | number }) {
  const t = useTranslations('visitors');
  const [days, setDays] = useState<7 | 30>(7);
  const [retries, setRetries] = useState(0);
  // The answer is kept with the request it belongs to; anything else is still loading.
  const want = `${projectId}:${days}:${reloadKey ?? ''}:${retries}`;
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);

  useEffect(() => {
    let live = true;
    const done = (l: Load) => { if (live) setAnswer({ key: want, load: l }); };
    api.get(`/api/projects/${encodeURIComponent(projectId)}/analytics?days=${days}`)
      .then((body) => { const data = parseAppAnalytics(body); done(data ? { state: 'ready', data } : { state: 'error' }); })
      // not this creator's project, or signed out: say nothing
      .catch((e) => done(e instanceof ApiError && (e.status === 404 || e.status === 401) ? { state: 'hidden' } : { state: 'error' }));
    return () => { live = false; };
  }, [want, projectId, days]);

  const load: Load = answer && answer.key === want ? answer.load : { state: 'loading' };
  const retry = useCallback(() => setRetries((n) => n + 1), []);

  if (load.state === 'hidden') return null;
  const data = load.state === 'ready' ? load.data : null;
  const strip = data ? fillDays(data.series.visitors, data.days) : [];
  const peak = Math.max(1, ...strip.map((d) => d.value));

  return (
    <div className="mb-5 rounded-lg border border-border bg-card p-3" aria-labelledby="visitors-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id="visitors-title" className="font-medium">{t('title')}</h3>
          <p className="text-xs text-muted">{t('hint')}</p>
        </div>
        <div role="group" className="flex gap-1">
          {([7, 30] as const).map((d) => (
            <button key={d} onClick={() => setDays(d)} aria-pressed={days === d} className={`h-8 rounded-lg border px-3 text-xs transition ${days === d ? 'border-accent bg-surface font-medium' : 'border-border hover:bg-surface'}`}>
              {t('range', { days: d })}
            </button>
          ))}
        </div>
      </div>

      {load.state === 'loading' && <p className="mt-3 text-sm text-muted">{t('loading')}</p>}
      {load.state === 'error' && (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-warning">{t('error')}</p>
          <button onClick={retry} className="h-8 rounded-lg border border-border px-3 text-xs transition hover:bg-surface">{t('retry')}</button>
        </div>
      )}

      {data && (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {SHOWN.map((m) => (
              <div key={m} className="rounded-lg bg-surface px-3 py-2">
                <dt className="text-xs text-muted">{t(`metric.${m}`)}</dt>
                <dd className="font-display text-xl font-semibold tabular-nums">{data.totals[m]}</dd>
              </div>
            ))}
          </dl>
          {data.totals.pageviews === 0 ? (
            <p className="mt-3 text-sm text-muted">{t('empty')}</p>
          ) : (
            <div className="mt-3 flex h-12 items-end gap-0.5" role="img" aria-label={t('stripLabel', { days: data.days })}>
              {strip.map((d) => (
                <div key={d.day} title={`${d.day}: ${d.value}`} className="flex-1 rounded-t bg-accent/70" style={{ height: `${Math.max(4, (d.value / peak) * 100)}%`, opacity: d.value ? 1 : 0.25 }} />
              ))}
            </div>
          )}
          {data.apk && (
            <div className="mt-3">
              <h4 className="text-xs font-medium text-muted">{t('apk.title')}</h4>
              <dl className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {APK_METRICS.map((m) => (
                  <div key={m} className="rounded-lg bg-surface px-3 py-2">
                    <dt className="text-xs text-muted">{t(`apk.${m}`)}</dt>
                    <dd className="font-display text-xl font-semibold tabular-nums">{data.apk!.totals[m]}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-1 text-xs text-muted">{t('apk.hint')}</p>
            </div>
          )}
          <div className="mt-3">
            <h4 className="text-xs font-medium text-muted">{t('events')}</h4>
            {data.events.length === 0 ? (
              <p className="mt-1 text-xs text-muted">{t('noEvents')}</p>
            ) : (
              <ul className="mt-1 divide-y divide-border text-sm">
                {data.events.map((e) => (
                  <li key={e.name} className="flex justify-between gap-2 py-1"><span className="font-mono text-xs">{e.name}</span><span className="tabular-nums">{e.count}</span></li>
                ))}
              </ul>
            )}
          </div>
          {data.since && <p className="mt-2 text-xs text-muted">{t('since', { date: data.since })}</p>}
        </>
      )}
    </div>
  );
}
