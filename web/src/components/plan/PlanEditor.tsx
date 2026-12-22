'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { cleanPlanDraft, PLAN_LIMITS, type EditablePlan } from '@/lib/planEdit';

const input = 'w-full rounded-lg border border-border bg-surface px-3 py-2 text-foreground outline-none transition placeholder:text-subtle focus:border-accent';
const btnPrimary = 'inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-4 font-semibold text-white transition hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50';
const btnSecondary = 'inline-flex min-h-10 items-center justify-center rounded-lg border border-border px-4 font-medium text-foreground transition hover:bg-surface';

/** The outline in editable form: what the app is, its features (remove, change, add), its style. Build sends the cleaned outline. */
export function PlanEditor({ plan, onBuild, onCancel }: { plan: EditablePlan; onBuild: (p: EditablePlan) => void; onCancel: () => void }) {
  const t = useTranslations('parity.plan');
  const [summary, setSummary] = useState(plan.summary);
  const [features, setFeatures] = useState<string[]>(plan.features);
  const [style, setStyle] = useState(plan.style);
  const [extra, setExtra] = useState('');
  const draft = cleanPlanDraft({ summary, features: [...features, extra], style });

  const add = () => {
    const f = extra.trim();
    if (!f || features.length >= PLAN_LIMITS.features) return;
    setFeatures([...features, f]); setExtra('');
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (draft) onBuild(draft); }} className="mt-3 space-y-3">
      <label className="block text-sm text-muted">{t('summaryLabel')}
        <textarea value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={PLAN_LIMITS.summary} rows={2} className={`${input} mt-1`} />
      </label>
      <fieldset>
        <legend className="text-sm text-muted">{t('featuresLabel')}</legend>
        <ul className="mt-1 space-y-2">
          {features.map((f, i) => (
            <li key={i} className="flex gap-2">
              <input value={f} maxLength={PLAN_LIMITS.feature} aria-label={t('featureLabel', { n: i + 1 })}
                onChange={(e) => setFeatures(features.map((x, j) => (j === i ? e.target.value : x)))} className={input} />
              <button type="button" onClick={() => setFeatures(features.filter((_, j) => j !== i))} aria-label={t('removeFeature', { feature: f || String(i + 1) })}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border text-muted transition hover:bg-surface hover:text-foreground">
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden><path strokeLinecap="round" strokeWidth={2} d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </li>
          ))}
        </ul>
        {features.length < PLAN_LIMITS.features && (
          <div className="mt-2 flex gap-2">
            <input value={extra} maxLength={PLAN_LIMITS.feature} onChange={(e) => setExtra(e.target.value)} placeholder={t('addFeaturePlaceholder')} aria-label={t('addFeature')}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} className={input} />
            <button type="button" onClick={add} disabled={!extra.trim()} className={btnSecondary}>{t('addFeature')}</button>
          </div>
        )}
      </fieldset>
      <label className="block text-sm text-muted">{t('styleLabel')}
        <input value={style} onChange={(e) => setStyle(e.target.value)} maxLength={PLAN_LIMITS.style} className={`${input} mt-1`} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!draft} className={btnPrimary}>{t('buildEdited')}</button>
        <button type="button" onClick={onCancel} className={btnSecondary}>{t('cancelEdit')}</button>
      </div>
    </form>
  );
}
