'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { MAX_STEP_CHARS } from '@/lib/planEdit';

/** The steps for a big change: edit or remove any, then make the change with them, make it without them, or cancel. */
export function ChangePlanCard({ summary, steps, onGo, onDirect, onCancel }: {
  summary: string; steps: string[]; onGo: (steps: string[]) => void; onDirect: () => void; onCancel: () => void;
}) {
  const t = useTranslations('parity.changePlan');
  const [list, setList] = useState(steps);
  const input = 'w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground outline-none focus:border-accent';
  return (
    <div className="shrink-0 border-b border-border px-3 py-3" aria-live="polite">
      <p className="text-sm font-medium text-foreground">{t('title')}</p>
      <p className="mt-1 text-sm text-muted">{summary}</p>
      <ol className="mt-2 space-y-1.5">
        {list.map((s, i) => (
          <li key={i} className="flex gap-2">
            <textarea rows={2} value={s} maxLength={MAX_STEP_CHARS} aria-label={t('stepLabel', { n: i + 1 })} onChange={(e) => setList(list.map((x, j) => (j === i ? e.target.value : x)))} className={`${input} resize-y`} />
            <button type="button" onClick={() => setList(list.filter((_, j) => j !== i))} aria-label={t('removeStep', { n: i + 1 })}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted transition hover:bg-surface">
              <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden><path strokeLinecap="round" strokeWidth={2} d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => onGo(list)} className="inline-flex h-9 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-white transition hover:bg-accent-deep">{t('go')}</button>
        <button type="button" onClick={onDirect} className="inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm font-medium text-foreground transition hover:bg-surface">{t('direct')}</button>
        <button type="button" onClick={onCancel} className="inline-flex h-9 items-center rounded-lg px-2.5 text-sm font-medium text-accent-hover transition hover:bg-surface">{t('cancel')}</button>
      </div>
    </div>
  );
}
