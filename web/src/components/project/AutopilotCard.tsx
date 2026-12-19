'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { api, ApiError } from '@/lib/api';
import { useCheckout } from '@/components/upgrade/useCheckout';
import { errorKey, parseAutopilotStatus, resultLine, shouldPoll, type AutopilotStatus, type Goal, type Proposal } from '@/lib/autopilot';

// Autopilot (docs/AUTOPILOT.md): the creator picks a goal; once a week one proposed change with its reason; nothing changes until
// they approve; the change becomes a normal new version; one-tap undo; 7 days later the goal number before and after, with an honest
// label. Hidden unless the server says Autopilot is available to this account (AUTOPILOT_ENABLED).
export function AutopilotCard({ projectId, onAppChanged }: { projectId: string; onAppChanged?: () => void }) {
  const t = useTranslations('autopilot');
  const locale = useLocale();
  const [status, setStatus] = useState<AutopilotStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastStatus = useRef<string | null>(null);
  const checkout = useCheckout('autopilot');
  const ref = useRef<HTMLElement | null>(null);
  const path = `/api/projects/${encodeURIComponent(projectId)}/autopilot`;

  const load = useCallback(() => api.get(path).then(
    (body) => {
      const s = parseAutopilotStatus(body);
      setStatus(s);
      // A change made or undone in the background: the page shows the new version.
      const st = s && s.available ? s.current?.status ?? s.history[0]?.status ?? null : null;
      if (lastStatus.current === 'making' && st !== 'making') onAppChanged?.();
      lastStatus.current = st;
    },
    (e) => setStatus(e instanceof ApiError && [401, 403, 404, 503].includes(e.status) ? { available: false } : null),
  ), [path, onAppChanged]);

  useEffect(() => {
    let live = true;
    api.get(path).then((body) => { if (live) { const s = parseAutopilotStatus(body); setStatus(s); lastStatus.current = s && s.available ? s.current?.status ?? null : null; } },
      (e) => { if (live) setStatus(e instanceof ApiError && [401, 403, 404, 503].includes(e.status) ? { available: false } : null); });
    return () => { live = false; };
  }, [path]);
  useEffect(() => {
    if (!shouldPoll(status)) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [status, load]);
  // Opened from the Autopilot email or notification: bring the card into view.
  useEffect(() => {
    if (status?.available && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('autopilot') === '1') ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [status?.available]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); await load(); } catch (e) { setError(errorKey(e instanceof ApiError ? e.data?.code : null)); } finally { setBusy(false); }
  };

  if (!status || !status.available) return null;
  const fmt = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString(locale, { month: 'short', day: 'numeric' }) : '');
  const goalSelect = (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted">{t('goalLabel')}</span>
      <select value={status.goal} disabled={busy} onChange={(e) => void act(() => api.put(path, { goal: e.target.value as Goal, lang: locale }))} className="h-9 rounded-lg border border-border bg-card px-2 text-sm">
        {status.goals.map((g) => <option key={g} value={g}>{t(`goal.${g}`)}</option>)}
      </select>
    </label>
  );

  const undo = (p: Proposal) => act(async () => {
    try { await api.post(`${path}/proposals/${p.id}/undo`, {}); } catch (e) {
      if (e instanceof ApiError && e.data?.code === 'later_changes' && window.confirm(t('undoConfirm'))) { await api.post(`${path}/proposals/${p.id}/undo`, { confirm: true }); return; }
      if (e instanceof ApiError && e.data?.code === 'later_changes') return;
      throw e;
    }
    onAppChanged?.();
  });

  const result = (p: Proposal) => {
    const r = resultLine(p);
    if (r.key === 'none') return null;
    return (
      <>
        <p className="mt-1 text-sm">{t(`result.${r.key}`, { ...r.values, metric: t(`metric.${p.goal}`) })}</p>
        {p.manualChange && <p className="mt-1 text-xs text-muted">{t('result.manual')}</p>}
      </>
    );
  };

  const c = status.current;
  const cr = status.credits;
  // Too few credits for the next step: an idea to switch on, a change to approve an open idea.
  const short = !!cr && (cr.left < (c?.status === 'proposed' ? cr.cost.change : cr.cost.idea));
  return (
    <section ref={ref} aria-labelledby="autopilot-title" className="mt-4 max-w-xl rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="autopilot-title" className="font-display text-base font-semibold">{t('title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('hint')}</p>
        </div>
        {status.enabled && (
          <button disabled={busy} onClick={() => void act(() => api.put(path, { enabled: false }))} className="h-8 rounded-lg border border-border px-3 text-xs transition hover:bg-surface">{t('turnOff')}</button>
        )}
      </div>

      {cr && (
        <div className="mt-3 rounded-lg bg-surface p-3 text-sm">
          <p className="font-medium">{t('credits.left', { count: cr.left, date: fmt(cr.resetsAt) })}</p>
          <p className="mt-1 text-xs text-muted">{t('credits.costs', { idea: cr.cost.idea, change: cr.cost.change })}</p>
          {short && (
            <>
              <p className="mt-2 text-warning">{cr.plan === 'pro' ? t('credits.outPro', { date: fmt(cr.resetsAt) }) : t('credits.outFree', { date: fmt(cr.resetsAt), count: cr.proGrant })}</p>
              {cr.plan === 'free' && (
                <button disabled={checkout.state === 'starting'} onClick={() => void checkout.start()} className="mt-2 h-9 rounded-lg bg-accent px-3 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-60">{t('credits.getPro', { count: cr.proGrant })}</button>
              )}
              {checkout.state === 'failed' && <p role="alert" className="mt-1 text-xs text-warning">{t('errors.generic')}</p>}
            </>
          )}
        </div>
      )}

      {!status.enabled && (
        <div className="mt-3 space-y-3">
          {goalSelect}
          {!status.published ? <p className="text-sm text-warning">{t('errors.not_published')}</p>
            : status.needsPro ? (cr ? null : <p className="text-sm text-warning">{t('errors.needs_pro')}</p>)
            : <button disabled={busy} onClick={() => void act(() => api.put(path, { enabled: true, goal: status.goal, lang: locale }))} className="h-10 rounded-lg bg-accent px-4 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-60">{t('turnOn')}</button>}
        </div>
      )}

      {status.enabled && (
        <div className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {goalSelect}
            <span className="text-xs text-muted">{t('now', { count: status.now[status.goal], metric: t(`metric.${status.goal}`) })}</span>
          </div>

          {!c && <p className="mt-3 text-sm text-muted">{t('waiting')}</p>}

          {c && (
            <div className="mt-3 rounded-lg bg-surface p-3">
              <p className="text-xs font-medium text-muted">{t('proposal.title')} · {t(`risk.${c.risk}`)}</p>
              <p className="mt-1 text-[15px] font-medium">{c.changeText}</p>
              <p className="mt-1 text-sm text-muted">{t('proposal.why', { reason: c.reason })}</p>
              {c.status === 'proposed' && (
                <>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button disabled={busy} onClick={() => void act(() => api.post(`${path}/proposals/${c.id}/approve`))} className="h-10 rounded-lg bg-accent px-4 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-60">{cr ? t('approveCost', { count: cr.cost.change }) : t('approve')}</button>
                    <button disabled={busy} onClick={() => void act(() => api.post(`${path}/proposals/${c.id}/skip`))} className="h-10 rounded-lg border border-border px-4 text-sm transition hover:bg-card">{t('skip')}</button>
                  </div>
                  <p className="mt-2 text-xs text-muted">{t('approveNote')}{c.expiresAt ? ` ${t('expires', { date: fmt(c.expiresAt) })}` : ''}</p>
                </>
              )}
              {c.status === 'making' && <p role="status" className="mt-3 text-sm">{t('making')}</p>}
              {c.status === 'made' && (
                <>
                  <p className="mt-3 text-sm text-success">{t('made', { date: fmt(c.madeAt) })}</p>
                  {result(c)}
                  {c.canUndo && <button disabled={busy} onClick={() => void undo(c)} className="mt-3 h-9 rounded-lg border border-border px-3 text-sm transition hover:bg-card">{t('undo')}</button>}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {error && <p role="alert" className="mt-3 text-sm text-warning">{t(`errors.${error}`)}</p>}

      {status.history.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium">{t('historyTitle')}</summary>
          <ul className="mt-2 divide-y divide-border">
            {status.history.map((p) => (
              <li key={p.id} className="py-2">
                <p className="text-xs text-muted">{fmt(p.createdAt)} · {t(`status.${p.status}`)}{p.status === 'reverted' && p.revertedAt ? ` · ${t('reverted', { date: fmt(p.revertedAt) })}` : ''}</p>
                <p className="text-sm">{p.changeText}</p>
                {p.status === 'failed' && <p className="text-xs text-warning">{t('failed')}</p>}
                {result(p)}
                {p.canUndo && <button disabled={busy} onClick={() => void undo(p)} className="mt-1 h-8 rounded-lg border border-border px-3 text-xs transition hover:bg-surface">{t('undo')}</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
